import {sourceFor, fileStem, sizeLabel, timeLabel, remembered} from "./inputs.js?v=2";
import {sourcePages} from "./source-pages.js";

const by = id => document.getElementById(id);
const maxBytes = 200 * 1024 * 1024;
const maxSeconds = 20 * 60;
const limitMessage = "기기 내 변환은 200 MiB·20분까지 지원합니다. 더 큰 영상은 PC에서 Python 도구로 변환하세요.";
const channels = ["link", "file"];
let generation = 0, controller, worker, currentFile, pendingId = "";
const objectURLs = [];
function objectURL(blob) {
  const url = URL.createObjectURL(blob);
  objectURLs.push(url);
  return url;
}
function status(text = "", kind = "info") {
  by("status").textContent = text;
  by("status").hidden = !text;
  by("status").dataset.kind = kind;
}
function clear() {
  generation++;
  controller?.abort();
  controller = new AbortController();
  worker?.terminate();
  worker = null;
  currentFile = null;
  pendingId = "";
  const player = by("listen");
  player.pause();
  player.removeAttribute("src");
  player.load();
  for (const url of objectURLs.splice(0)) URL.revokeObjectURL(url);
  for (const id of ["missing","result","direct-help","convert","audio-save","video-save","listen","busy","forget","credit"]) by(id).hidden = true;
  for (const id of ["audio-save","video-save","direct-open"]) by(id).removeAttribute("href");
  by("youtube-open")?.removeAttribute("href");
  const editionPage = by("edition-page");
  if (editionPage) { editionPage.hidden = true; editionPage.removeAttribute("href"); }
  by("remember").checked = false;
  for (const id of ["local-file","linked-file"]) by(id).value = "";
  status();
  return generation;
}
function tab(which) {
  clear();
  for (const name of channels) {
    const active = name === which;
    const button = by(name + "-tab");
    button.setAttribute("aria-selected", String(active));
    button.tabIndex = active ? 0 : -1;
    by(name + "-panel").hidden = !active;
  }
}
for (const name of channels) {
  const button = by(name + "-tab");
  button.onclick = () => tab(name);
  button.onkeydown = event => {
    if (!["ArrowLeft","ArrowRight","Home","End"].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === "Home" ? "link" : event.key === "End" ? "file" : channels.find(n => n !== name);
    tab(next);
    by(next + "-tab").focus();
  };
}
function offer(id, url, name, label) {
  const button = by(id);
  button.href = url; button.download = name; button.hidden = false;
  if (label) button.textContent = label;
}
function result(kind, title, meta) {
  by("result-type").textContent = kind;
  by("result-title").textContent = title;
  by("result-meta").textContent = meta;
  by("result").hidden = false;
}
function audioReady(url, name) {
  offer("audio-save", url, name, "MP3 저장");
  by("listen").src = url;
  by("listen").hidden = false;
}
function asset(path, ext) {
  const pattern = new RegExp("^media/[a-zA-Z0-9_-]+\\." + ext + "$");
  if (typeof path !== "string" || !pattern.test(path)) throw new Error("원본 등록 정보가 올바르지 않습니다.");
  return new URL(path, document.baseURI).href;
}
function showEntry(item) {
  const audio = asset(item.audio, "mp3"), video = asset(item.video, "mp4");
  const name = fileStem(item.title + ".mp4");
  result("공개 원본", item.title, timeLabel(item.seconds) + "  ·  MP3 " + sizeLabel(item.audioBytes) + "  ·  MP4 " + sizeLabel(item.videoBytes));
  offer("video-save", video, name + ".mp4", "MP4 저장");
  audioReady(audio, name + ".mp3");
  if (item.credit) {
    const credit = by("credit");
    credit.replaceChildren(document.createTextNode(item.credit));
    if (item.creditUrl && /^https:\/\//i.test(item.creditUrl)) {
      const link = document.createElement("a");
      link.href = item.creditUrl; link.textContent = "라이선스·출처"; link.target = "_blank"; link.rel = "noopener";
      credit.append(" · ", link);
    }
    credit.hidden = false;
  }
  status("받을 파일 형식을 선택하세요.");
}
function useFile(file, kind = "내 파일") {
  currentFile = file;
  by("missing").hidden = true;
  result(kind, file.name, sizeLabel(file.size));
  if (!file.size) {
    status("비어 있는 파일입니다. 다른 파일을 선택하세요.", "error");
    return;
  }
  const ext = file.name.match(/\.([a-z0-9]{1,8})$/i)?.[1].toUpperCase();
  if (ext === "MP3") {
    audioReady(objectURL(file), file.name);
    status("원본 MP3를 그대로 저장할 수 있습니다.");
    return;
  }
  const video = file.type.startsWith("video/") || ["MP4","MOV","M4V"].includes(ext);
  const label = video ? (ext || "원본 영상") + " 저장" : (ext ? ext + " 원본 저장" : "원본 저장");
  offer("video-save", objectURL(file), file.name, label);
  by("convert").hidden = file.size > maxBytes;
  if (file.size > maxBytes) status(limitMessage, "error");
  else status("MP3 만들기를 누르면 이 기기에서 변환합니다.");
}
async function remoteFile({url, mediaType}, signal) {
  const response = await fetch(url, {credentials:"omit", referrerPolicy:"no-referrer", signal});
  if (!response.ok) throw new Error("원본 파일을 열 수 없습니다.");
  const responseType = (response.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
  if (["text/html","application/xhtml+xml","application/json"].includes(responseType)) {
    await response.body?.cancel();
    throw new Error("이 주소는 웹페이지를 엽니다. 제공처의 다운로드 파일 주소를 사용하세요.");
  }
  const tooLarge = () => new Error(limitMessage);
  if (Number(response.headers.get("Content-Length")) > maxBytes) { await response.body?.cancel(); throw tooLarge(); }
  if (!response.body) throw new Error("이 브라우저에서는 원본을 파일로 저장한 뒤 선택해 주세요.");
  const reader = response.body.getReader(), chunks = [];
  let size = 0;
  try {
    while (true) {
      const {value, done} = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxBytes) { await reader.cancel(); throw tooLarge(); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  let name = new URL(url).pathname.split("/").pop() || "원본.mp4";
  try { name = decodeURIComponent(name); } catch { /* keep the literal path component */ }
  return new File(chunks, name.replace(/[\\/]/g,"-"), {type:mediaType || "video/mp4"});
}
by("sample").onclick = () => {
  clear();
  by("video-url").value = "https://youtu.be/HOfdboHvshg";
  by("video-url").focus();
  status("예제 주소를 넣었습니다. 원본 찾기를 누르세요.");
};
by("video-url").oninput = () => clear();
by("lookup").onsubmit = async event => {
  event.preventDefault();
  const run = clear();
  let target;
  try {
    target = sourceFor(by("video-url").value);
    status("원본을 확인하고 있습니다…");
    if (target.url) {
      const file = await remoteFile(target, controller.signal);
      if (run === generation) useFile(file, "원본 주소");
      return;
    }
    const response = await fetch("./entries/" + target.id + ".json", {signal:controller.signal, cache:"no-cache"});
    if (run !== generation) return;
    if (response.ok) {
      const item = await response.json();
      if (run === generation) showEntry(item);
      return;
    }
    if (response.status !== 404) throw new Error("목록을 불러올 수 없습니다. 잠시 후 다시 시도하세요.");
    const local = await remembered("get", target.id).catch(() => undefined);
    if (run !== generation) return;
    pendingId = target.id;
    if (local?.blob instanceof Blob) {
      useFile(new File([local.blob], local.name, {type:local.blob.type}), "이 기기에 연결된 원본");
      by("forget").hidden = false;
    } else {
      const openVideo = by("youtube-open");
      if (openVideo) openVideo.href = "https://www.youtube.com/watch?v=" + target.id;
      const source = sourcePages.get(target.id);
      const editionPage = by("edition-page");
      if (source && editionPage) {
        editionPage.href = source.url;
        editionPage.textContent = source.label;
        editionPage.hidden = false;
      }
      by("missing").hidden = false;
      status((source ? source.title + "입니다." : "영상 주소를 인식했습니다.") + " 이 영상의 다운로드용 원본이 소리 작업실에 등록되어 있지 않습니다.");
    }
  } catch (error) {
    if (run !== generation) return;
    if (target?.url) { by("direct-open").href = target.url; by("direct-help").hidden = false; }
    status(error instanceof TypeError ? "파일을 읽을 수 없습니다. 원본을 폰에 저장한 뒤 ‘내 파일’에서 선택하세요." : error.message, "error");
  }
};
for (const inputId of ["local-file","linked-file"]) {
  by(inputId).onchange = async event => {
    const file = event.target.files[0];
    if (!file) return;
    const id = inputId === "linked-file" ? pendingId : "";
    const save = Boolean(id && by("remember").checked);
    const run = clear();
    pendingId = id;
    useFile(file);
    if (!save || !file.size) return;
    try {
      await remembered("put", id, {blob:file, name:file.name});
      if (run === generation) by("forget").hidden = false;
    } catch {
      if (run === generation) status("브라우저에 파일을 기억할 공간이 부족하거나 저장이 제한됐습니다. 지금 변환은 가능합니다.");
    }
  };
}
by("forget").onclick = async () => {
  const run = generation, id = pendingId;
  try {
    await remembered("delete", id);
    if (run !== generation) return;
    by("forget").hidden = true;
    status("이 기기에 기억한 원본 연결을 해제했습니다.");
  } catch { if (run === generation) status("연결을 해제하지 못했습니다. 다시 시도하세요.", "error"); }
};
function durationOf(file) {
  return new Promise(resolve => {
    const el = document.createElement("audio"), url = URL.createObjectURL(file);
    const end = () => {
      const duration = el.duration;
      el.onloadedmetadata = el.onerror = null;
      clearTimeout(timer); el.removeAttribute("src"); el.load(); URL.revokeObjectURL(url); resolve(duration);
    };
    const timer = setTimeout(end, 4000);
    el.preload = "metadata"; el.onloadedmetadata = el.onerror = end; el.src = url;
  });
}
async function readAudio(file) {
  const Context = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!Context) throw new Error("이 브라우저는 오디오 변환을 지원하지 않습니다.");
  if (await durationOf(file) > maxSeconds) throw new Error(limitMessage);
  let audio;
  try {
    const decoder = new Context(2, 1, 44100);
    audio = await decoder.decodeAudioData(await file.arrayBuffer());
  } catch { throw new Error("소리를 읽지 못했습니다. 오디오 트랙이 있는 MP4(AAC)·M4A·WAV 파일을 선택하세요."); }
  if (audio.duration > maxSeconds) throw new Error(limitMessage);
  if (!audio.length || !audio.numberOfChannels) throw new Error("오디오 트랙을 찾지 못했습니다.");
  if (audio.numberOfChannels <= 2) return audio;
  const mixer = new Context(2, audio.length, audio.sampleRate), input = mixer.createBufferSource();
  input.buffer = audio; input.connect(mixer.destination); input.start();
  return mixer.startRendering();
}
function stopEncoding() {
  worker?.terminate(); worker = null; by("busy").hidden = true;
}
by("convert").onclick = async () => {
  const run = generation, file = currentFile;
  if (!file) return;
  by("convert").hidden = true;
  by("busy").hidden = false;
  by("progress").removeAttribute("value");
  by("progress-text").textContent = "오디오 트랙 읽는 중…";
  status();
  function failed(message) {
    if (run !== generation) return;
    stopEncoding(); by("convert").hidden = false; status(message, "error");
  }
  try {
    const audio = await readAudio(file);
    if (run !== generation) return;
    let offset = 0;
    worker = new Worker("./mp3-worker.js");
    worker.onerror = () => failed("인코더를 시작할 수 없습니다. 페이지를 다시 열어 주세요.");
    worker.onmessage = ({data}) => {
      if (run !== generation || !worker) return;
      if (data.type === "error") { failed("MP3 변환에 실패했습니다. 다른 원본을 선택해 주세요."); return; }
      if (data.type === "done") {
        stopEncoding();
        audioReady(objectURL(data.blob), fileStem(file.name) + ".mp3");
        by("result-meta").textContent = timeLabel(audio.duration) + "  ·  192 kbps  ·  MP3 " + sizeLabel(data.blob.size);
        status("MP3가 준비되었습니다. ‘MP3 저장’을 누르세요.");
        return;
      }
      if (data.type !== "next") return;
      const percent = Math.floor(100 * offset / audio.length);
      by("progress").value = percent; by("progress-text").textContent = "MP3 변환 중 · " + percent + "%";
      if (offset >= audio.length) { worker.postMessage({type:"end"}); return; }
      const length = Math.min(1152 * 32, audio.length - offset);
      const left = new Float32Array(length), transfers = [left.buffer];
      audio.copyFromChannel(left, 0, offset);
      let right;
      if (audio.numberOfChannels === 2) {
        right = new Float32Array(length); audio.copyFromChannel(right, 1, offset); transfers.push(right.buffer);
      }
      offset += length;
      worker.postMessage({type:"pcm", left, right}, transfers);
    };
    worker.postMessage({type:"start", channels:audio.numberOfChannels, sampleRate:audio.sampleRate});
  } catch (error) { failed(error.message); }
};

const sharedId = new URLSearchParams(location.search).get("v");
if (/^[A-Za-z0-9_-]{11}$/.test(sharedId || "")) {
  by("video-url").value = "https://youtu.be/" + sharedId;
  by("lookup").requestSubmit();
}
