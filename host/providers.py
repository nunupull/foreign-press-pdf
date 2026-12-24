"""Model provider implementations (Codex CLI, OpenAI-compatible, Gemini, Anthropic)."""

import json
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
from time import monotonic, sleep
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlsplit
from urllib.request import Request, urlopen

from settings import Settings, redact


ROOT = Path(__file__).resolve().parent
CREATE_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)
JSON_OBJECT_ONLY_HOSTS = ("api.deepseek.com",)


class ProviderError(Exception):
    """User-facing provider error."""


class RetryableProviderError(ProviderError):
    """Transient error that may succeed on retry."""


class CancelledError(ProviderError):
    """Raised when the user cancels or disconnects the active job."""


def find_program(env_name, commands):
    setting = os.getenv(env_name, "").strip()
    if setting:
        path = Path(setting)
        if path.is_absolute() and path.is_file():
            return path
        raise ProviderError(f"{env_name} 指定的程序不存在。请检查本机安装。")
    for command in commands:
        exe = shutil.which(command)
        if exe and Path(exe).suffix.lower() not in {".cmd", ".bat", ".ps1"}:
            return Path(exe)
    return None


def desktop_roots():
    if os.name != "nt":
        return []
    programs = Path(os.getenv("ProgramFiles", r"C:\Program Files"))
    windows_apps = programs / "WindowsApps"
    patterns = ("OpenAI.Codex_*", "OpenAI.ChatGPT_*")
    roots = []
    try:
        for pattern in patterns:
            for app in windows_apps.glob(pattern):
                version = tuple(map(int, re.findall(r"\d+", app.name.split("_")[1])))
                roots.append((version, app / "app" / "resources"))
    except OSError:
        pass
    if roots:
        return [root for _, root in sorted(roots, reverse=True)]
    powershell = Path(os.getenv("SystemRoot", r"C:\Windows")) / "System32/WindowsPowerShell/v1.0/powershell.exe"
    try:
        result = run_process([
            powershell, "-NoProfile", "-NonInteractive", "-Command",
            "'OpenAI.Codex','OpenAI.ChatGPT' | ForEach-Object { Get-AppxPackage -Name $_ -ErrorAction SilentlyContinue } | "
            "Sort-Object Version -Descending | Select-Object -ExpandProperty InstallLocation",
        ], ROOT, timeout=8)
    except (OSError, subprocess.TimeoutExpired, CancelledError):
        return []
    return [Path(line.strip()) / "app" / "resources" for line in result.stdout.splitlines() if line.strip()]


def find_codex():
    direct = find_program("READING_PDF_CODEX", ("codex.exe", "codex"))
    if direct:
        return direct
    resources = os.getenv("CODEX_ELECTRON_RESOURCES_PATH", "")
    candidates = [Path(resources) / "codex.exe"] if resources else []
    candidates.extend(root / "codex.exe" for root in desktop_roots())
    if local := os.getenv("LOCALAPPDATA"):
        local = Path(local)
        candidates += [local / "Programs" / "Codex" / "resources" / "codex.exe"]
        candidates += list((local / "OpenAI" / "Codex" / "bin").glob("*/codex.exe"))
    if roaming := os.getenv("APPDATA"):
        npm = Path(roaming) / "npm" / "node_modules" / "@openai"
        vendor_roots = (
            npm / "codex",
            *npm.glob("codex-win32-*"),
            *(npm / "codex" / "node_modules" / "@openai").glob("codex-win32-*"),
        )
        for vendor in vendor_roots:
            candidates += list((vendor / "vendor").glob("*/codex/codex.exe"))
            candidates += list((vendor / "vendor").glob("*/bin/codex.exe"))
    found = next((exe for exe in candidates if exe.is_file()), None)
    if not found:
        raise ProviderError("找不到 Codex。请安装 ChatGPT 桌面应用 / Codex CLI，或在扩展「设置」中改用 API Key / Ollama。")
    return found


def run_process(args, cwd, text=None, timeout=180, *, strip_api_keys=False, cancel_event=None):
    """Run a child process with cooperative cancellation and timeout."""
    env = os.environ.copy()
    if strip_api_keys:
        for name in ("OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_ACCESS_TOKEN"):
            env.pop(name, None)
    if cancel_event is not None and cancel_event.is_set():
        raise CancelledError("任务已取消。")
    proc = subprocess.Popen(
        [str(arg) for arg in args],
        cwd=cwd,
        stdin=subprocess.PIPE if text is not None else subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
        env=env,
        creationflags=CREATE_NO_WINDOW,
    )
    deadline = monotonic() + timeout
    payload = text
    try:
        while True:
            if cancel_event is not None and cancel_event.is_set():
                proc.terminate()
                try:
                    proc.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=2)
                raise CancelledError("任务已取消。")
            remaining = deadline - monotonic()
            if remaining <= 0:
                proc.terminate()
                try:
                    proc.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=2)
                raise subprocess.TimeoutExpired(args, timeout)
            step = min(0.25, remaining) if cancel_event is not None else remaining
            try:
                stdout, stderr = proc.communicate(input=payload, timeout=step)
                return subprocess.CompletedProcess(args, proc.returncode, stdout, stderr)
            except subprocess.TimeoutExpired:
                # Input was already buffered/sent on first communicate() call.
                payload = None
    finally:
        if proc.poll() is None:
            proc.kill()
            try:
                proc.wait(timeout=2)
            except subprocess.TimeoutExpired:
                pass


def extract_json_object(text):
    """Parse a JSON object from model output, tolerating Markdown code fences."""
    if not isinstance(text, str):
        raise ValueError("Empty response")
    cleaned = text.strip().lstrip("\ufeff")
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```[a-zA-Z0-9_-]*\s*", "", cleaned)
        cleaned = re.sub(r"\s*```$", "", cleaned).strip()
    try:
        parsed = json.loads(cleaned)
        if isinstance(parsed, dict):
            return parsed
    except ValueError:
        pass
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start != -1 and end > start:
        parsed = json.loads(cleaned[start:end + 1])
        if isinstance(parsed, dict):
            return parsed
    raise ValueError("Response does not contain a JSON object")


def strip_additional_properties(schema):
    """Convert a strict JSON Schema into a Gemini-compatible responseSchema subset."""
    if isinstance(schema, list):
        return [strip_additional_properties(item) for item in schema]
    if not isinstance(schema, dict):
        return schema
    cleaned = {}
    for key, value in schema.items():
        if key == "additionalProperties":
            continue
        cleaned[key] = strip_additional_properties(value)
    return cleaned


def _http_json(url, method="GET", headers=None, body=None, timeout=180, settings=None, cancel_event=None):
    if cancel_event is not None and cancel_event.is_set():
        raise CancelledError("任务已取消。")
    req_headers = {"User-Agent": "foreign-press-pdf/2.3"}
    if headers:
        req_headers.update(headers)
    data = None
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        req_headers.setdefault("Content-Type", "application/json; charset=utf-8")
    request = Request(url, data=data, headers=req_headers, method=method)
    try:
        with urlopen(request, timeout=timeout) as response:
            if cancel_event is not None and cancel_event.is_set():
                raise CancelledError("任务已取消。")
            raw = response.read().decode("utf-8", errors="replace")
            return response.status, json.loads(raw) if raw.strip() else {}
    except HTTPError as error:
        raw = ""
        try:
            raw = error.read().decode("utf-8", errors="replace")[:1200]
        except OSError:
            pass
        finally:
            try:
                error.close()
            except OSError:
                pass
        raise _classify_http_error(error.code, raw, settings) from None
    except (TimeoutError, socket.timeout):
        raise RetryableProviderError("模型接口响应超时") from None
    except URLError as error:
        reason = redact(str(error.reason), settings)
        if "refused" in reason.lower() or "11434" in url:
            raise ProviderError("无法连接模型接口，请确认服务已启动（如 Ollama）且地址正确。") from None
        raise RetryableProviderError(f"模型接口连接失败（{reason[:80]}）") from None
    except ValueError:
        raise RetryableProviderError("模型接口返回了无法解析的数据") from None


def _error_detail(raw, settings):
    try:
        data = json.loads(raw)
        if isinstance(data, dict):
            err = data.get("error")
            if isinstance(err, dict) and isinstance(err.get("message"), str):
                return redact(err["message"].strip(), settings)
            if isinstance(err, str):
                return redact(err.strip(), settings)
            if isinstance(data.get("message"), str):
                return redact(data["message"].strip(), settings)
    except ValueError:
        pass
    return redact(" ".join(raw.split()), settings)


def _classify_http_error(code, raw, settings):
    detail = _error_detail(raw, settings)
    short = f"：{detail[:140]}" if detail else ""
    if code in (401, 403):
        return ProviderError(f"API Key 无效或没有权限（HTTP {code}）{short}")
    if code == 429:
        return RetryableProviderError(f"接口请求频率受限（HTTP 429）{short}")
    if code in (408, 409, 500, 502, 503, 504):
        return RetryableProviderError(f"模型服务暂时不可用（HTTP {code}）")
    if code == 404:
        return ProviderError(f"找不到接口或模型（HTTP 404）{short}")
    return ProviderError(f"模型接口返回错误（HTTP {code}）{short}")


class CodexProvider:
    def __init__(self, settings: Settings):
        self.settings = settings
        self.executable = None

    def _exe(self):
        if self.executable is None:
            self.executable = find_codex()
        return self.executable

    def check(self, cancel_event=None):
        codex = self._exe()
        try:
            result = run_process(
                [codex, "login", "status"],
                ROOT,
                timeout=30,
                strip_api_keys=True,
                cancel_event=cancel_event,
            )
        except subprocess.TimeoutExpired:
            raise ProviderError("检查 Codex 登录超时。请打开 ChatGPT 桌面应用，确认已登录后重试。") from None
        if result.returncode or not re.search(r"logged in using chatgpt", result.stdout + result.stderr, re.I):
            raise ProviderError("Codex 尚未用 ChatGPT 账号登录。请先登录，或在扩展「设置」中改用 API Key / Ollama。")
        return f"Codex 已登录（{self.settings.model}）" if self.settings.model else "Codex 已登录"

    def complete_json(self, system_prompt, user_text, schema, *, work, name, timeout=180, cancel_event=None):
        codex = self._exe()
        schema_path = work / f"{name}-schema.json"
        result_path = work / f"{name}-result.json"
        schema_path.write_text(json.dumps(schema), encoding="utf-8")
        result_path.unlink(missing_ok=True)
        args = [
            codex, "exec", "--ignore-user-config", "--ephemeral", "--skip-git-repo-check",
            "--sandbox", "read-only", "--disable", "shell_tool", "--disable", "apps",
            "--disable", "multi_agent", "--disable", "browser_use",
            "-c", 'approval_policy="never"', "-c", 'web_search="disabled"',
        ]
        if self.settings.model:
            args.extend(["--model", self.settings.model])
        if self.settings.reasoning_effort:
            args.extend(["-c", f'model_reasoning_effort="{self.settings.reasoning_effort}"'])
        args.extend(["--output-schema", schema_path, "--output-last-message", result_path, "-"])
        prompt = system_prompt + "\n\n" + user_text
        try:
            result = run_process(args, work, prompt, timeout=timeout, strip_api_keys=True, cancel_event=cancel_event)
        except subprocess.TimeoutExpired:
            raise RetryableProviderError("Codex 生成超时") from None
        if result.returncode:
            details = (result.stderr + "\n" + result.stdout[-1600:]).lower()
            if re.search(r"usage limit|rate limit|quota|too many requests|\b429\b", details):
                raise ProviderError("Codex 用量暂时受限。请查看 ChatGPT 用量，稍后重试。")
            if re.search(r"not logged in|unauthorized|authentication|refresh token|\b401\b", details):
                raise ProviderError("Codex 登录可能已失效。请重新登录 ChatGPT 后重试。")
            if re.search(r"timed out|stream disconnected|error sending request|network|connection|\b50[234]\b", details):
                raise RetryableProviderError("Codex 网络连接中断")
            raise ProviderError("Codex 未能生成内容。请检查本机连接或切换到其他模型接口。")
        try:
            return extract_json_object(result_path.read_text(encoding="utf-8-sig"))
        except (OSError, ValueError):
            raise RetryableProviderError("Codex 返回的数据不完整") from None


class OpenAICompatibleProvider:
    def __init__(self, settings: Settings):
        self.settings = settings
        host = (urlsplit(settings.base_url).hostname or "").lower()
        self._prefer_json_object = host in JSON_OBJECT_ONLY_HOSTS

    def _headers(self):
        headers = {}
        if self.settings.api_key:
            headers["Authorization"] = f"Bearer {self.settings.api_key}"
        return headers

    def check(self, cancel_event=None):
        if not self.settings.base_url or not self.settings.model:
            raise ProviderError("请在设置中填写接口地址和模型名称。")
        models_url = self.settings.base_url.rstrip("/") + "/models"
        try:
            _, data = _http_json(
                models_url, headers=self._headers(), timeout=20, settings=self.settings, cancel_event=cancel_event
            )
            items = data.get("data") if isinstance(data, dict) else None
            if isinstance(items, list):
                ids = {item.get("id") for item in items if isinstance(item, dict) and isinstance(item.get("id"), str)}
                if ids and self.settings.model not in ids:
                    return f"{self.settings.label()} 已连通（注意：模型列表中未直接看到 {self.settings.model}，若为别名可忽略）"
            return f"{self.settings.label()} 已连接"
        except ProviderError as error:
            if "HTTP 401" in str(error) or "HTTP 403" in str(error) or "无法连接" in str(error):
                raise
            # Some compatible proxies only expose /chat/completions.
            url = self.settings.base_url.rstrip("/") + "/chat/completions"
            body = {
                "model": self.settings.model,
                "messages": [{"role": "user", "content": "ping"}],
                "max_tokens": 1,
            }
            _http_json(url, method="POST", headers=self._headers(), body=body, timeout=25,
                       settings=self.settings, cancel_event=cancel_event)
            return f"{self.settings.label()} 已连接"

    def _send(self, system_prompt, user_text, schema, mode, timeout, cancel_event):
        url = self.settings.base_url.rstrip("/") + "/chat/completions"
        messages = [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_text},
        ]
        body = {
            "model": self.settings.model,
            "messages": messages,
        }
        lower_model = self.settings.model.lower()
        if not re.search(r"(?:^|/)(?:o[134](?:\b|-)|gpt-5|deepseek-reasoner)", lower_model):
            body["temperature"] = 0.2
        if mode == "json_schema":
            body["response_format"] = {
                "type": "json_schema",
                "json_schema": {"name": "reading_output", "strict": True, "schema": schema},
            }
        elif mode == "json_object":
            body["response_format"] = {"type": "json_object"}
            messages[0] = {
                "role": "system",
                "content": system_prompt + "\n\n必须仅返回一个合法的 JSON 对象，严格满足以下 JSON Schema：\n"
                + json.dumps(schema, ensure_ascii=False, separators=(",", ":")),
            }
        else:
            messages[0] = {
                "role": "system",
                "content": system_prompt + "\n\n必须仅返回一个合法的 JSON 对象（不要加解释或 Markdown 代码块），严格满足以下 JSON Schema：\n"
                + json.dumps(schema, ensure_ascii=False, separators=(",", ":")),
            }
        _, data = _http_json(
            url, method="POST", headers=self._headers(), body=body,
            timeout=timeout, settings=self.settings, cancel_event=cancel_event,
        )
        choices = data.get("choices") if isinstance(data, dict) else None
        if not isinstance(choices, list) or not choices:
            raise RetryableProviderError("模型未返回候选内容")
        message = choices[0].get("message") if isinstance(choices[0], dict) else None
        content = message.get("content") if isinstance(message, dict) else None
        if isinstance(content, list):
            content = "".join(part.get("text", "") for part in content if isinstance(part, dict))
        if not isinstance(content, str) or not content.strip():
            raise RetryableProviderError("模型返回了空内容")
        return extract_json_object(content)

    def complete_json(self, system_prompt, user_text, schema, *, work, name, timeout=180, cancel_event=None):
        modes = ("json_object", "plain") if self._prefer_json_object else ("json_schema", "json_object", "plain")
        last_error = None
        for index, mode in enumerate(modes):
            try:
                return self._send(system_prompt, user_text, schema, mode, timeout, cancel_event)
            except ValueError:
                raise RetryableProviderError("模型返回内容不是合法 JSON") from None
            except ProviderError as error:
                if isinstance(error, (RetryableProviderError, CancelledError)):
                    raise
                text = str(error).lower()
                is_format_error = (
                    ("http 400" in text or "http 422" in text)
                    and any(tok in text for tok in ("response_format", "json_schema", "schema", "structured", "json_object", "unsupported"))
                )
                if is_format_error and index + 1 < len(modes):
                    if mode == "json_schema":
                        self._prefer_json_object = True
                    last_error = error
                    continue
                raise
        raise last_error or ProviderError("模型接口不支持 JSON 输出。")


class GeminiProvider:
    _EFFORT_BUDGETS = {"low": 1024, "medium": 4096, "high": 8192}

    def __init__(self, settings: Settings):
        self.settings = settings
        self._use_schema = True
        self._use_thinking = True

    def _headers(self):
        return {"x-goog-api-key": self.settings.api_key} if self.settings.api_key else {}

    def _model_path(self):
        return quote(self.settings.model.removeprefix("models/"), safe=".-_:")

    def _thinking_config(self):
        if not self._use_thinking:
            return None
        lower = self.settings.model.lower()
        if "gemini-2.5" not in lower:
            return None
        effort = self.settings.reasoning_effort
        if effort in self._EFFORT_BUDGETS:
            return {"thinkingBudget": self._EFFORT_BUDGETS[effort]}
        # Disable redundant default thinking chains on deterministic translation/JSON flash tasks.
        if "flash" in lower:
            return {"thinkingBudget": 0}
        return None

    def check(self, cancel_event=None):
        if not self.settings.api_key or not self.settings.model:
            raise ProviderError("请在设置中填写 Gemini 的 API Key 和模型名称。")
        url = f"{self.settings.base_url.rstrip('/')}/models/{self._model_path()}"
        _http_json(url, headers=self._headers(), timeout=20, settings=self.settings, cancel_event=cancel_event)
        return f"{self.settings.label()} 已连接"

    def complete_json(self, system_prompt, user_text, schema, *, work, name, timeout=180, cancel_event=None):
        url = f"{self.settings.base_url.rstrip('/')}/models/{self._model_path()}:generateContent"
        for _ in range(3):
            use_schema = self._use_schema
            thinking = self._thinking_config()
            gen_config = {"responseMimeType": "application/json", "temperature": 0.2}
            if thinking is not None:
                gen_config["thinkingConfig"] = thinking
            sys_text = system_prompt
            if use_schema:
                gen_config["responseSchema"] = strip_additional_properties(schema)
            else:
                sys_text += "\n\n必须仅返回一个合法的 JSON 对象，严格满足以下 JSON Schema：\n" + json.dumps(
                    schema, ensure_ascii=False, separators=(",", ":")
                )
            body = {
                "systemInstruction": {"parts": [{"text": sys_text}]},
                "contents": [{"role": "user", "parts": [{"text": user_text}]}],
                "generationConfig": gen_config,
            }
            try:
                _, data = _http_json(
                    url, method="POST", headers=self._headers(), body=body,
                    timeout=timeout, settings=self.settings, cancel_event=cancel_event,
                )
            except ProviderError as error:
                lower_err = str(error).lower()
                if not isinstance(error, (RetryableProviderError, CancelledError)) and "http 400" in lower_err:
                    if thinking is not None and "thinking" in lower_err:
                        self._use_thinking = False
                        continue
                    if use_schema:
                        self._use_schema = False
                        continue
                    if thinking is not None:
                        self._use_thinking = False
                        continue
                raise
            candidates = data.get("candidates") if isinstance(data, dict) else None
            if not isinstance(candidates, list) or not candidates:
                raise RetryableProviderError("Gemini 未返回内容")
            parts = candidates[0].get("content", {}).get("parts", [])
            text = "".join(part.get("text", "") for part in parts if isinstance(part, dict))
            try:
                return extract_json_object(text)
            except ValueError:
                raise RetryableProviderError("Gemini 返回内容不是合法 JSON") from None
        raise ProviderError("Gemini 接口未能返回 JSON。")


class AnthropicProvider:
    def __init__(self, settings: Settings):
        self.settings = settings

    def _headers(self):
        headers = {"anthropic-version": "2023-06-01"}
        if self.settings.api_key:
            headers["x-api-key"] = self.settings.api_key
        return headers

    def check(self, cancel_event=None):
        if not self.settings.api_key or not self.settings.model:
            raise ProviderError("请在设置中填写 Anthropic 的 API Key 和模型名称。")
        url = self.settings.base_url.rstrip("/") + "/models"
        _http_json(url, headers=self._headers(), timeout=20, settings=self.settings, cancel_event=cancel_event)
        return f"{self.settings.label()} 已连接"

    def complete_json(self, system_prompt, user_text, schema, *, work, name, timeout=180, cancel_event=None):
        url = self.settings.base_url.rstrip("/") + "/messages"
        body = {
            "model": self.settings.model,
            "max_tokens": 8192,
            "temperature": 0.2,
            "system": [{"type": "text", "text": system_prompt, "cache_control": {"type": "ephemeral"}}],
            "messages": [{"role": "user", "content": user_text}],
            "tools": [{
                "name": "emit_result",
                "description": "Return the structured JSON output matching the schema.",
                "input_schema": schema,
            }],
            "tool_choice": {"type": "tool", "name": "emit_result"},
        }
        _, data = _http_json(
            url, method="POST", headers=self._headers(), body=body,
            timeout=timeout, settings=self.settings, cancel_event=cancel_event,
        )
        blocks = data.get("content") if isinstance(data, dict) else None
        if isinstance(blocks, list):
            for block in blocks:
                if isinstance(block, dict) and block.get("type") == "tool_use" and isinstance(block.get("input"), dict):
                    return block["input"]
        raise RetryableProviderError("Claude 未返回结构化 JSON 结果")


def build_provider(settings: Settings):
    if settings.backend == "codex":
        return CodexProvider(settings)
    if settings.backend == "openai":
        return OpenAICompatibleProvider(settings)
    if settings.backend == "gemini":
        return GeminiProvider(settings)
    if settings.backend == "anthropic":
        return AnthropicProvider(settings)
    raise ProviderError(f"不支持的模型后端：{settings.backend}")


def sleep_with_cancel(seconds, cancel_event=None):
    if cancel_event is None:
        sleep(seconds)
        return
    if cancel_event.wait(seconds):
        raise CancelledError("任务已取消。")
