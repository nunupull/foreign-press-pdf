const pdfUrls = new Set();
const worker = chrome.runtime.getURL("background.js");

async function cropIllustration(screenshot, crop) {
  const image = await createImageBitmap(await (await fetch(screenshot)).blob());
  try {
    const x = Math.round(crop.x * image.width);
    const y = Math.round(crop.y * image.height);
    const width = Math.min(image.width - x, Math.round(crop.width * image.width));
    const height = Math.min(image.height - y, Math.round(crop.height * image.height));
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", { alpha: false });
    for (const longest of [650, 480, 350]) {
      const scale = Math.min(1, longest / Math.max(width, height));
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      context.drawImage(image, x, y, width, height, 0, 0, canvas.width, canvas.height);
      const png = canvas.toDataURL("image/png").split(",")[1];
      if (png && png.length <= 290000) return png;
    }
  } finally {
    image.close();
  }
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message.target !== "download" || sender.id !== chrome.runtime.id ||
      sender.tab || (sender.url && sender.url !== worker)) return;
  if (message.action === "release") {
    if (pdfUrls.delete(message.url)) URL.revokeObjectURL(message.url);
    reply({ empty: pdfUrls.size === 0 });
    return;
  }
  if (message.action === "crop") {
    cropIllustration(message.screenshot, message.crop).then((png) => reply({ png }), () => reply({}));
    return true;
  }
  if (message.action !== "create") return;
  try {
    const chunks = message.chunks.map((chunk) => Uint8Array.from(atob(chunk), (byte) => byte.charCodeAt(0)));
    const url = URL.createObjectURL(new Blob(chunks, { type: "application/pdf" }));
    pdfUrls.add(url);
    reply({ url });
  } catch {
    reply({ error: "invalid PDF data" });
  }
});
