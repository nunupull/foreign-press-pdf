import { redactText } from "./settings.js";

export function installCrashNet(pageName, getSummary = () => "") {
  const host = document.querySelector("#crash-banner");
  if (!host) return;

  let lastDiagnostic = "";

  function showCrash(rawError) {
    const rawText = rawError instanceof Error
      ? `${rawError.name}: ${rawError.message}`
      : String(rawError || "未知界面异常");
    const version = globalThis.chrome?.runtime?.getManifest?.()?.version || "2.3.0";
    const summary = redactText(getSummary());
    lastDiagnostic = [
      `foreign-press-pdf v${version} (${pageName})`,
      summary ? `profile: ${summary}` : "",
      `error: ${redactText(rawText).slice(0, 320)}`,
    ].filter(Boolean).join("\n");

    host.replaceChildren();
    const title = document.createElement("p");
    title.className = "crash-title";
    title.textContent = "界面遇到意外错误，已拦截崩溃。";

    const actions = document.createElement("div");
    actions.className = "crash-actions";

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "link";
    copyBtn.textContent = "复制脱敏诊断";
    copyBtn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(lastDiagnostic);
        copyBtn.textContent = "已复制";
      } catch {
        copyBtn.textContent = "复制失败";
      }
    });

    const reloadBtn = document.createElement("button");
    reloadBtn.type = "button";
    reloadBtn.className = "link";
    reloadBtn.textContent = "重新加载";
    reloadBtn.addEventListener("click", () => location.reload());

    actions.append(copyBtn, reloadBtn);
    host.append(title, actions);
    host.hidden = false;
  }

  window.addEventListener("error", (event) => {
    showCrash(event.error || event.message);
  });
  window.addEventListener("unhandledrejection", (event) => {
    showCrash(event.reason);
  });
}
