const youtubeHosts = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"]);
const shortHosts = new Set(["youtu.be", "www.youtu.be"]);
const directTypes = new Map([
  ["mp3", "audio/mpeg"], ["wav", "audio/wav"], ["m4a", "audio/mp4"],
  ["mp4", "video/mp4"], ["m4v", "video/mp4"]
]);

export function sourceFor(text) {
  const value = text.trim();
  const error = () => new Error("유튜브 영상·Shorts 링크 또는 HTTPS MP3·WAV·M4A·MP4 파일 주소를 넣어 주세요.");
  if (!value || value.length > 8192) throw error();
  let url;
  try {
    url = new URL(/^[a-z][a-z\d+.-]*:/i.test(value) ? value : "https://" + value);
  } catch { throw error(); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw error();
  const path = url.pathname.replace(/^\/+|\/+$/g, "").split("/");
  let id;
  if (shortHosts.has(url.hostname) && !url.port && path.length === 1) {
    id = path[0];
  } else if (youtubeHosts.has(url.hostname) && !url.port) {
    if (path.length === 1 && path[0] === "watch" && url.searchParams.getAll("v").length === 1)
      id = url.searchParams.get("v");
    if (path.length === 2 && ["shorts", "live", "embed"].includes(path[0])) id = path[1];
  } else if (url.protocol === "https:") {
    const extension = url.pathname.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase();
    const mediaType = directTypes.get(extension);
    if (mediaType) return {url: url.href, mediaType};
  }
  if (!/^[\w-]{11}$/.test(id || "")) throw error();
  return {id};
}

export function fileStem(name) {
  return name.replace(/\.[^.]+$/, "").replace(/[\u0000-\u001f/\\:*?"<>|]/g, "-").trim().slice(0, 100) || "C&M Air";
}

export function timeLabel(seconds) {
  const s = Math.max(0, Math.round(seconds));
  return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
}

export function sizeLabel(n) {
  if (n < 1000000) return Math.round(n / 1000) + " KB";
  return (n / 1000000).toFixed(1) + " MB";
}

export async function remembered(action, id, entry) {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open("cnmair-source-files", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("files");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("브라우저 저장소가 사용 중입니다."));
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("files", action === "get" ? "readonly" : "readwrite");
      const store = tx.objectStore("files");
      const request = action === "put" ? store.put(entry, id) :
        action === "delete" ? store.delete(id) : store.get(id);
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error || new Error("저장소 작업이 취소되었습니다."));
      tx.onerror = () => reject(tx.error);
    });
  } finally { db.close(); }
}
