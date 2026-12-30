// Only the local server can do this (tools/screenshots.mjs); the public site downloads the picture
export async function saveToFolder(image, place) {
  if (!['localhost', '127.0.0.1'].includes(window.location.hostname)) return false;
  try {
    const reply = await fetch('/__screenshot', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image, place }),
    });
    return reply.ok && Boolean((await reply.json()).file);
  } catch {
    return false;
  }
}
