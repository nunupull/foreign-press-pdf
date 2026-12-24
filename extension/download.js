const blobUrls = new Set();
const worker = globalThis.chrome?.runtime?.getURL ? chrome.runtime.getURL("background.js") : "";

export function decodeBase64Chunk(chunk) {
  if (typeof Uint8Array.fromBase64 === "function") {
    return Uint8Array.fromBase64(chunk);
  }
  const binary = atob(chunk);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function cropIllustration(screenshot, crop) {
  const image = await createImageBitmap(await (await fetch(screenshot)).blob());
  try {
    const x = Math.round(crop.x * image.width);
    const y = Math.round(crop.y * image.height);
    const width = Math.min(image.width - x, Math.round(crop.width * image.width));
    const height = Math.min(image.height - y, Math.round(crop.height * image.height));
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", { alpha: false });
    const tryEncode = (longest, mime, quality) => {
      const scale = Math.min(1, longest / Math.max(width, height));
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      context.fillStyle = "white";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, x, y, width, height, 0, 0, canvas.width, canvas.height);
      const dataUrl = quality !== undefined ? canvas.toDataURL(mime, quality) : canvas.toDataURL(mime);
      const encoded = dataUrl.split(",")[1];
      return encoded && encoded.length <= 420000 ? { data: encoded, mime } : null;
    };
    if (Math.max(width, height) <= 1000) {
      const png = tryEncode(1000, "image/png");
      if (png && png.data.length <= 200000) return png;
    }
    for (const [longest, quality] of [[1400, 0.86], [1100, 0.82], [820, 0.78]]) {
      const jpg = tryEncode(longest, "image/jpeg", quality);
      if (jpg) return jpg;
    }
  } finally {
    image.close();
  }
}

globalThis.chrome?.runtime?.onMessage?.addListener((message, sender, reply) => {
  if (message.target !== "download" || sender.id !== chrome.runtime.id ||
      sender.tab || (sender.url && sender.url !== worker)) return;
  if (message.action === "release") {
    if (blobUrls.delete(message.url)) URL.revokeObjectURL(message.url);
    reply({ empty: blobUrls.size === 0 });
    return;
  }
  if (message.action === "crop") {
    cropIllustration(message.screenshot, message.crop).then((result) => reply(result || {}), () => reply({}));
    return true;
  }
  if (message.action !== "create") return;
  try {
    const mime = typeof message.mime === "string" && message.mime ? message.mime : "application/pdf";
    const chunks = message.chunks.map(decodeBase64Chunk);
    const url = URL.createObjectURL(new Blob(chunks, { type: mime }));
    blobUrls.add(url);
    reply({ url });
  } catch {
    reply({ error: "invalid binary data" });
  }
});
