/* =========================================================
   솔빛중 2학년 한자 마스터 — 메인 애플리케이션 로직
   ========================================================= */

(() => {
  "use strict";

  // ----------------- 저장소 키 & 상태 -----------------
  const LS_CUSTOM_WORDS = "hanja_master_custom_words_v1";
  const LS_WRONG_MAP = "hanja_master_wrong_v1";
  const LS_API_URL = "hanja_master_api_url_v1";
  const LS_USER_NAME = "hanja_master_user_name_v1";

  const state = {
    customWords: [],
    sheetWords: [],
    wrongMap: {},         // key -> { key, wordId, hanja, lesson, correctAnswer, lastUserAnswer, wrongCount, lastWrongAt, resolved }
    apiUrl: "",
    userName: "학생",
    sheetConnected: false,

    // 연습장 상태
    studyMode: "grid",    // 'grid' | 'idioms' | 'flashcard'
    studyLesson: "ALL",
    studySearch: "",
    hideMeaning: false,
    hideHanja: false,
    onlyMulti: false,
    fcList: [],
    fcIndex: 0,
    fcFlipped: false,

    // 모달 상태
    modalList: [],
    modalIndex: 0,
    showWriteGuide: true,

    // 퀴즈 상태
    selectedQuizLessons: new Set(LESSONS.map((l) => l.id)),
    quizActive: false,
    quizIsRetest: false,
    quizQueue: [],
    quizIndex: 0,
    quizScore: 0,
    quizCombo: 0,
    quizCorrect: 0,
    quizPerfect: 0,
    quizWrongItems: [],
    quizAwaitingNext: false,

    // 오답노트 상태
    wrongFilter: "unresolved", // 'unresolved' | 'resolved'
    wrongSort: "count"
  };

  // ----------------- 유틸리티 -----------------
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function canonicalKey(word) {
    return word.multiPairs
      ? `${word.hanja}|MULTI`
      : `${word.hanja}|${word.sound}`;
  }

  function formatWordAnswer(word) {
    if (word.multiPairs && word.multiPairs.length) {
      return word.multiPairs.map((p) => `${p.meaning} ${p.sound}`).join(" / ");
    }
    if (word.meanings.length >= 2) {
      return `${word.meanings.join(", ")} · ${word.sound}`;
    }
    return `${word.meanings[0]} ${word.sound}`;
  }

  function isMultiBonusWord(word) {
    return Boolean(
      (word.multiPairs && word.multiPairs.length >= 2) ||
      (word.meanings && word.meanings.length >= 2)
    );
  }

  function getAllWords() {
    // 기본 단어 + 구글 시트 추가 단어 + 로컬 추가 단어 (id 중복 제거)
    const map = new Map();
    for (const w of DEFAULT_WORDS) map.set(w.id, { ...w, source: "default" });
    for (const w of state.sheetWords) map.set(w.id, { ...w, source: "sheet" });
    for (const w of state.customWords) map.set(w.id, { ...w, source: "custom" });
    return Array.from(map.values());
  }

  function getAllLessons() {
    const baseIds = new Set(LESSONS.map((l) => l.id));
    const extras = [];
    for (const w of getAllWords()) {
      if (!baseIds.has(w.lesson)) {
        baseIds.add(w.lesson);
        extras.push({ id: w.lesson, label: w.lesson, pages: "추가 단원", theme: "추가된 한자" });
      }
    }
    return [...LESSONS, ...extras];
  }

  function findWordByKeyOrId(key, wordId) {
    const all = getAllWords();
    return all.find((w) => w.id === wordId) || all.find((w) => canonicalKey(w) === key) || null;
  }

  function shuffle(arr) {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = $("#toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add("hidden"), 2600);
  }

  // ----------------- Web Audio 효과음 -----------------
  let audioCtx = null;
  function playTone(type) {
    if (!$("#opt-sound-fx")?.checked) return;
    try {
      if (!audioCtx) {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return;
        audioCtx = new Ctx();
      }
      if (audioCtx.state === "suspended") audioCtx.resume();
      const now = audioCtx.currentTime;

      const playNote = (freq, start, dur, wave = "sine", vol = 0.14) => {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = wave;
        osc.frequency.setValueAtTime(freq, start);
        gain.gain.setValueAtTime(vol, start);
        gain.gain.exponentialRampToValueAtTime(0.001, start + dur);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(start);
        osc.stop(start + dur);
      };

      if (type === "correct") {
        playNote(523.25, now, 0.14);       // C5
        playNote(659.25, now + 0.09, 0.22); // E5
      } else if (type === "perfect") {
        playNote(523.25, now, 0.12, "triangle", 0.18);
        playNote(659.25, now + 0.08, 0.12, "triangle", 0.18);
        playNote(783.99, now + 0.16, 0.14, "triangle", 0.18);
        playNote(1046.5, now + 0.24, 0.38, "triangle", 0.2);
      } else if (type === "wrong") {
        playNote(240, now, 0.16, "sawtooth", 0.09);
        playNote(190, now + 0.12, 0.24, "sawtooth", 0.09);
      }
    } catch (_) {
      // 오디오 차단 환경 무시
    }
  }

  // ----------------- 컨페티 애니메이션 (Perfect 축하) -----------------
  function launchConfetti() {
    const canvas = $("#confetti-canvas");
    const ctx = canvas.getContext("2d");
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;

    const colors = ["#F59E0B", "#C84B31", "#10B981", "#3B82F6", "#EC4899", "#FACC15"];
    const pieces = Array.from({ length: 75 }, () => ({
      x: canvas.width * (0.2 + Math.random() * 0.6),
      y: canvas.height * 0.32,
      vx: (Math.random() - 0.5) * 11,
      vy: -Math.random() * 11 - 4,
      size: 6 + Math.random() * 6,
      rot: Math.random() * Math.PI * 2,
      vrot: (Math.random() - 0.5) * 0.25,
      color: colors[Math.floor(Math.random() * colors.length)],
      life: 1
    }));

    let frame = 0;
    function tick() {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      let alive = false;
      for (const p of pieces) {
        p.x += p.vx;
        p.y += p.vy;
        p.vy += 0.34;
        p.rot += p.vrot;
        p.life -= 0.013;
        if (p.life > 0) {
          alive = true;
          ctx.save();
          ctx.globalAlpha = Math.max(0, p.life);
          ctx.translate(p.x, p.y);
          ctx.rotate(p.rot);
          ctx.fillStyle = p.color;
          ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size * 0.65);
          ctx.restore();
        }
      }
      frame++;
      if (alive && frame < 110) {
        requestAnimationFrame(tick);
      } else {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
    }
    requestAnimationFrame(tick);
  }

  // ----------------- 로컬 저장소 로드/세이브 -----------------
  function loadLocalState() {
    try {
      const cw = localStorage.getItem(LS_CUSTOM_WORDS);
      if (cw) state.customWords = JSON.parse(cw);
    } catch (_) {}

    try {
      const wm = localStorage.getItem(LS_WRONG_MAP);
      if (wm) state.wrongMap = JSON.parse(wm);
    } catch (_) {}

    state.userName = localStorage.getItem(LS_USER_NAME) || "학습자";

    // URL 쿼리 파라미터(?api=...)가 있으면 최우선 적용 (카카오톡 공유 링크 자동 연동!)
    const params = new URLSearchParams(window.location.search);
    const urlApi = params.get("api");
    const savedApi = localStorage.getItem(LS_API_URL) || "";

    if (urlApi && urlApi.startsWith("https://")) {
      state.apiUrl = urlApi.trim();
      localStorage.setItem(LS_API_URL, state.apiUrl);
    } else if (savedApi) {
      state.apiUrl = savedApi;
    } else if (typeof DEFAULT_API_URL === "string" && DEFAULT_API_URL.trim()) {
      state.apiUrl = DEFAULT_API_URL.trim();
    }
  }

  function saveCustomWords() {
    localStorage.setItem(LS_CUSTOM_WORDS, JSON.stringify(state.customWords));
  }

  function saveWrongMap() {
    localStorage.setItem(LS_WRONG_MAP, JSON.stringify(state.wrongMap));
    updateWrongBadges();
  }

  // ----------------- 구글 시트 연동 API -----------------
  async function syncFromSheet(silent = false) {
    if (!state.apiUrl) {
      updateConnectionUI(false);
      return false;
    }
    try {
      const url = `${state.apiUrl}?action=sync&user=${encodeURIComponent(state.userName)}`;
      const res = await fetch(url, { method: "GET" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || "시트 응답 오류");

      // 1. 시트 단어장 병합
      if (Array.isArray(data.words)) {
        state.sheetWords = data.words
          .filter((w) => w.hanja && w.sound && w.meanings && w.meanings.length)
          .map((w) => ({
            id: w.id || `sheet-${w.lesson}-${w.hanja}-${w.sound}`,
            lesson: w.lesson || "추가 단원",
            hanja: w.hanja,
            meanings: Array.isArray(w.meanings) ? w.meanings : String(w.meanings).split(",").map((s) => s.trim()).filter(Boolean),
            sound: String(w.sound).trim(),
            aliases: Array.isArray(w.aliases) ? w.aliases : undefined,
            tip: w.tip || "",
            idiom: w.idiom || "",
            multiPairs: Array.isArray(w.multiPairs) && w.multiPairs.length ? w.multiPairs : undefined
          }));
      }

      // 2. 시트 오답 기록 병합 (로컬과 최신 기록 기준으로 통합)
      if (Array.isArray(data.wrongs)) {
        for (const item of data.wrongs) {
          const key = item.key || `${item.hanja}|${item.sound || ""}`;
          const existing = state.wrongMap[key];
          if (!existing || new Date(item.lastWrongAt || 0) >= new Date(existing.lastWrongAt || 0)) {
            state.wrongMap[key] = {
              key,
              wordId: item.wordId || (existing ? existing.wordId : ""),
              hanja: item.hanja,
              lesson: item.lesson || "",
              correctAnswer: item.correctAnswer || "",
              lastUserAnswer: item.lastUserAnswer || "",
              wrongCount: Math.max(Number(item.wrongCount) || 1, existing ? existing.wrongCount : 0),
              lastWrongAt: item.lastWrongAt || new Date().toISOString(),
              resolved: Boolean(item.resolved)
            };
          }
        }
        saveWrongMap();
      }

      updateConnectionUI(true);
      refreshAllViews();
      if (!silent) showToast("구글 시트 동기화 완료! ✅");
      return true;
    } catch (err) {
      updateConnectionUI(false);
      if (!silent) showToast("시트 연결 실패: URL과 배포 권한('모든 사용자')을 확인해주세요.");
      return false;
    }
  }

  async function postToSheet(payload) {
    if (!state.apiUrl) return null;
    try {
      // text/plain 으로 전송해 Apps Script CORS preflight 회피!
      const res = await fetch(state.apiUrl, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({ ...payload, userName: state.userName })
      });
      if (!res.ok) return null;
      return await res.json();
    } catch (_) {
      return null;
    }
  }

  function updateConnectionUI(connected) {
    state.sheetConnected = connected;
    const dot = $("#sync-dot");
    const pill = $("#sheet-status-pill");
    if (connected) {
      dot.classList.add("connected");
      pill.textContent = "구글 시트 연결됨";
      pill.classList.add("connected");
    } else {
      dot.classList.remove("connected");
      pill.textContent = state.apiUrl ? "연결 확인 필요" : "로컬 저장 모드";
      pill.classList.remove("connected");
    }
    updateShareUrlInput();
  }

  // ----------------- 카카오톡 공유 URL 생성 -----------------
  function buildShareUrl() {
    const base = window.location.origin + window.location.pathname;
    if (window.location.protocol.startsWith("http")) {
      const defaultApi = typeof DEFAULT_API_URL === "string" ? DEFAULT_API_URL.trim() : "";
      if (state.apiUrl && state.apiUrl !== defaultApi) {
        return `${base}?api=${encodeURIComponent(state.apiUrl)}`;
      }
      return base;
    }
    return "웹에 올린 뒤 URL을 공유하세요 (README 참고)";
  }

  function updateShareUrlInput() {
    const input = $("#share-url-input");
    if (input) input.value = buildShareUrl();
    const nativeBtn = $("#btn-native-share");
    if (nativeBtn && navigator.share && window.location.protocol.startsWith("http")) {
      nativeBtn.classList.remove("hidden");
    }
  }

  async function copyText(text, successMsg) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      showToast(successMsg);
    } catch (_) {
      showToast("복사에 실패했어요. 직접 선택해서 복사해주세요.");
    }
  }

  // ----------------- 탭 전환 -----------------
  function switchTab(tabName) {
    $$(".tab-panel").forEach((p) => p.classList.toggle("active", p.id === `tab-${tabName}`));
    $$(".nav-item").forEach((b) => b.classList.toggle("active", b.dataset.tab === tabName));
    window.scrollTo({ top: 0, behavior: "smooth" });
    if (tabName === "wrong") renderWrongList();
    if (tabName === "quiz" && !state.quizActive) renderQuizSetup();
    if (tabName === "manage") renderManageTab();
  }

  // ----------------- 1. 연습장 렌더링 -----------------
  function getFilteredStudyWords() {
    const all = getAllWords();
    const q = state.studySearch.trim().toLowerCase();
    return all.filter((w) => {
      if (state.studyLesson !== "ALL" && w.lesson !== state.studyLesson) return false;
      if (state.onlyMulti && !isMultiBonusWord(w)) return false;
      if (q) {
        const hay = [
          w.hanja,
          w.sound,
          ...(w.meanings || []),
          ...(w.multiPairs ? w.multiPairs.flatMap((p) => [p.meaning, p.sound]) : []),
          w.tip || "",
          w.idiom || "",
          w.lesson
        ].join(" ").toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function renderStudyLessonChips() {
    const wrap = $("#study-lesson-chips");
    const lessons = getAllLessons();
    const allWords = getAllWords();

    const chips = [
      { id: "ALL", label: `전체 (${allWords.length})` },
      ...lessons.map((l) => {
        const cnt = allWords.filter((w) => w.lesson === l.id).length;
        return { id: l.id, label: `${l.label} (${cnt})` };
      })
    ];

    wrap.innerHTML = chips
      .map(
        (c) => `
      <button class="lesson-chip ${state.studyLesson === c.id ? "active" : ""}" data-lesson="${escapeHtml(c.id)}">
        ${escapeHtml(c.label)}
      </button>`
      )
      .join("");

    wrap.querySelectorAll(".lesson-chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.studyLesson = btn.dataset.lesson;
        renderStudyView();
      });
    });
  }

  function renderStudyView() {
    renderStudyLessonChips();
    const words = getFilteredStudyWords();
    $("#study-count-label").textContent = `표시 중: ${words.length}자`;

    const gridEl = $("#study-grid-view");
    const idiomsEl = $("#study-idioms-view");
    const fcEl = $("#study-flashcard-view");
    const toolbarEl = $("#study-toolbar");

    gridEl.classList.toggle("hidden", state.studyMode !== "grid");
    idiomsEl.classList.toggle("hidden", state.studyMode !== "idioms");
    fcEl.classList.toggle("hidden", state.studyMode !== "flashcard");
    toolbarEl.classList.toggle("hidden", state.studyMode === "idioms");

    if (state.studyMode === "grid") {
      renderStudyGrid(words);
    } else if (state.studyMode === "idioms") {
      renderIdiomGroups();
    } else if (state.studyMode === "flashcard") {
      initFlashcards(words);
    }
  }

  function renderStudyGrid(words) {
    const gridEl = $("#study-grid-view");
    if (!words.length) {
      gridEl.innerHTML = `
        <div class="empty-state" style="grid-column:1/-1">
          <div class="emoji">🔍</div>
          <p>조건에 맞는 한자가 없어요.</p>
        </div>`;
      return;
    }

    gridEl.innerHTML = words
      .map((w, idx) => {
        const key = canonicalKey(w);
        const wrongEntry = state.wrongMap[key];
        const isUnresolvedWrong = wrongEntry && !wrongEntry.resolved;
        const multi = isMultiBonusWord(w);
        const ansText = formatWordAnswer(w);

        return `
        <article class="hanja-card ${multi ? "is-multi" : ""}" data-idx="${idx}">
          <div class="hc-top">
            <span class="hc-lesson">${escapeHtml(w.lesson)}</span>
            ${
              multi
                ? `<span class="hc-star">${w.multiPairs ? "다음자" : "뜻 2개"}</span>`
                : isUnresolvedWrong
                ? `<span class="hc-wrong-dot">오답 ${wrongEntry.wrongCount}</span>`
                : ""
            }
          </div>
          <div class="hc-char ${state.hideHanja ? "masked" : ""}">${escapeHtml(w.hanja)}</div>
          <div class="hc-meaning ${state.hideMeaning ? "masked" : ""}">${escapeHtml(ansText)}</div>
          <div class="hc-tip">${escapeHtml(w.tip || w.idiom || "탭해서 따라 쓰기 연습!")}</div>
        </article>`;
      })
      .join("");

    gridEl.querySelectorAll(".hanja-card").forEach((card) => {
      card.addEventListener("click", () => {
        const idx = Number(card.dataset.idx);
        // 가리기 모드일 때 처음 탭하면 먼저 살짝 보여주고, 한 번 더 탭하면 상세/쓰기 모달 열기!
        if ((state.hideMeaning || state.hideHanja) && !card.classList.contains("revealed")) {
          card.classList.add("revealed");
          return;
        }
        openHanjaModal(words, idx);
      });
    });
  }

  function renderIdiomGroups() {
    const idiomsEl = $("#study-idioms-view");
    const allWords = getAllWords();
    const charLookup = new Map();
    for (const w of allWords) {
      if (!charLookup.has(w.hanja)) charLookup.set(w.hanja, w);
    }

    idiomsEl.innerHTML = IDIOM_GROUPS.map((g) => {
      const charButtons = g.chars
        .map((ch) => {
          const w = charLookup.get(ch);
          const ms = w ? `${w.meanings[0]}(${w.sound})` : "";
          return `
          <button type="button" class="idiom-char-btn" data-hanja="${escapeHtml(ch)}">
            <span class="ch">${escapeHtml(ch)}</span>
            <span class="ms">${escapeHtml(ms)}</span>
          </button>`;
        })
        .join("");

      return `
      <div class="idiom-card">
        <div class="idiom-head">
          <span class="idiom-title">${escapeHtml(g.title)}</span>
          <span class="lesson-pill">${escapeHtml(g.lesson)}</span>
        </div>
        <div class="idiom-reading">${escapeHtml(g.reading)}</div>
        <div class="idiom-meaning">${escapeHtml(g.meaning)}</div>
        <div class="idiom-tip">💡 ${escapeHtml(g.tip)}</div>
        <div class="idiom-chars">${charButtons}</div>
      </div>`;
    }).join("");

    idiomsEl.querySelectorAll(".idiom-char-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const ch = btn.dataset.hanja;
        const found = charLookup.get(ch);
        if (found) openHanjaModal([found], 0);
      });
    });
  }

  // ----------------- 플래시카드 모드 -----------------
  function initFlashcards(words) {
    state.fcList = words.slice();
    state.fcIndex = 0;
    state.fcFlipped = false;
    renderFlashcard();
  }

  function renderFlashcard() {
    const list = state.fcList;
    if (!list.length) {
      $("#fc-counter").textContent = "0 / 0";
      $("#fc-hanja").textContent = "—";
      $("#fc-lesson").textContent = "없음";
      $("#fc-back").classList.add("hidden");
      return;
    }
    const w = list[state.fcIndex];
    $("#fc-counter").textContent = `${state.fcIndex + 1} / ${list.length}`;
    $("#fc-lesson").textContent = w.lesson;
    $("#fc-hanja").textContent = w.hanja;
    $("#fc-meaning-sound").textContent = formatWordAnswer(w);
    $("#fc-tip").textContent = w.tip ? `💡 ${w.tip}` : "💡 뜻을 입으로 소리 내어 3번 읽어보세요!";
    $("#fc-idiom").textContent = w.idiom ? `📜 관련 성어·단어: ${w.idiom}` : "";
    $("#fc-back").classList.toggle("hidden", !state.fcFlipped);
  }

  // ----------------- 한자 상세 모달 + 손글씨 따라 쓰기 -----------------
  const pad = {
    canvas: null,
    ctx: null,
    drawing: false,
    lastX: 0,
    lastY: 0
  };

  function setupWritePad() {
    pad.canvas = $("#write-canvas");
    pad.ctx = pad.canvas.getContext("2d");
    pad.ctx.lineCap = "round";
    pad.ctx.lineJoin = "round";
    pad.ctx.lineWidth = 8;
    pad.ctx.strokeStyle = "#1E293B";

    const getPos = (e) => {
      const rect = pad.canvas.getBoundingClientRect();
      const scaleX = pad.canvas.width / rect.width;
      const scaleY = pad.canvas.height / rect.height;
      const clientX = e.touches ? e.touches[0].clientX : e.clientX;
      const clientY = e.touches ? e.touches[0].clientY : e.clientY;
      return { x: (clientX - rect.left) * scaleX, y: (clientY - rect.top) * scaleY };
    };

    const start = (e) => {
      e.preventDefault();
      pad.drawing = true;
      const p = getPos(e);
      pad.lastX = p.x;
      pad.lastY = p.y;
      pad.ctx.beginPath();
      pad.ctx.arc(p.x, p.y, 4, 0, Math.PI * 2);
      pad.ctx.fillStyle = "#1E293B";
      pad.ctx.fill();
    };

    const move = (e) => {
      if (!pad.drawing) return;
      e.preventDefault();
      const p = getPos(e);
      pad.ctx.beginPath();
      pad.ctx.moveTo(pad.lastX, pad.lastY);
      pad.ctx.lineTo(p.x, p.y);
      pad.ctx.stroke();
      pad.lastX = p.x;
      pad.lastY = p.y;
    };

    const end = () => {
      pad.drawing = false;
    };

    pad.canvas.addEventListener("mousedown", start);
    pad.canvas.addEventListener("mousemove", move);
    window.addEventListener("mouseup", end);
    pad.canvas.addEventListener("touchstart", start, { passive: false });
    pad.canvas.addEventListener("touchmove", move, { passive: false });
    pad.canvas.addEventListener("touchend", end);
  }

  function clearWritePad() {
    if (pad.ctx && pad.canvas) {
      pad.ctx.clearRect(0, 0, pad.canvas.width, pad.canvas.height);
    }
  }

  function openHanjaModal(list, index) {
    state.modalList = list;
    state.modalIndex = index;
    renderModalContent();
    $("#hanja-modal").classList.remove("hidden");
  }

  function renderModalContent() {
    const w = state.modalList[state.modalIndex];
    if (!w) return;
    $("#modal-lesson").textContent = w.lesson;
    $("#modal-hanja-title").textContent = w.hanja;
    $("#modal-meaning-sound").textContent = formatWordAnswer(w);
    $("#modal-idiom").textContent = w.idiom ? `📜 ${w.idiom}` : "";
    $("#modal-tip").textContent = w.tip || "소리 내어 뜻과 음을 읽으면서 3번 따라 써보세요!";
    $("#canvas-guide-char").textContent = w.hanja;
    $("#canvas-guide-char").style.opacity = state.showWriteGuide ? "1" : "0";
    clearWritePad();
  }

  // ----------------- 2. 퀴즈 게임 로직 -----------------
  function getUnresolvedWrongList() {
    return Object.values(state.wrongMap).filter((item) => !item.resolved);
  }

  function renderQuizSetup() {
    const lessons = getAllLessons();
    const allWords = getAllWords();
    const grid = $("#quiz-lesson-grid");

    grid.innerHTML = lessons
      .map((l) => {
        const cnt = allWords.filter((w) => w.lesson === l.id).length;
        const selected = state.selectedQuizLessons.has(l.id);
        return `
        <div class="quiz-lesson-item ${selected ? "selected" : ""}" data-lesson="${escapeHtml(l.id)}">
          <span>${selected ? "☑️" : "⬜"}</span>
          <span>${escapeHtml(l.label)} <small>(${cnt})</small></span>
        </div>`;
      })
      .join("");

    grid.querySelectorAll(".quiz-lesson-item").forEach((el) => {
      el.addEventListener("click", () => {
        const id = el.dataset.lesson;
        if (state.selectedQuizLessons.has(id)) {
          state.selectedQuizLessons.delete(id);
        } else {
          state.selectedQuizLessons.add(id);
        }
        renderQuizSetup();
      });
    });

    $("#quiz-wrong-badge").textContent = String(getUnresolvedWrongList().length);
  }

  function startQuiz(customWordList = null, isRetest = false) {
    let pool = [];
    if (customWordList) {
      pool = customWordList.slice();
    } else {
      const all = getAllWords();
      const raw = all.filter((w) => state.selectedQuizLessons.has(w.lesson));
      // 동일 한자+음 중복 제거 (예: 13과 面, 21-22과 面)
      const dedup = new Map();
      for (const w of raw) {
        const k = canonicalKey(w);
        if (!dedup.has(k)) dedup.set(k, w);
      }
      pool = Array.from(dedup.values());
    }

    if (!pool.length) {
      showToast("출제할 한자가 없어요! 범위를 먼저 선택해주세요.");
      return;
    }

    pool = shuffle(pool);
    const countVal = customWordList ? "all" : $("#quiz-count").value;
    if (countVal !== "all") {
      pool = pool.slice(0, Number(countVal));
    }

    state.quizActive = true;
    state.quizIsRetest = isRetest;
    state.quizQueue = pool;
    state.quizIndex = 0;
    state.quizScore = 0;
    state.quizCombo = 0;
    state.quizCorrect = 0;
    state.quizPerfect = 0;
    state.quizWrongItems = [];
    state.quizAwaitingNext = false;

    $("#quiz-setup-view").classList.add("hidden");
    $("#quiz-result-view").classList.add("hidden");
    $("#quiz-play-view").classList.remove("hidden");
    switchTab("quiz");
    renderCurrentQuestion();
  }

  function renderCurrentQuestion() {
    const w = state.quizQueue[state.quizIndex];
    const total = state.quizQueue.length;

    $("#quiz-progress-text").textContent = `${state.quizIndex + 1} / ${total}`;
    $("#quiz-progress-fill").style.width = `${(state.quizIndex / total) * 100}%`;
    $("#quiz-score").textContent = String(state.quizScore);

    const comboEl = $("#quiz-combo-badge");
    if (state.quizCombo >= 2) {
      comboEl.textContent = `🔥 ${state.quizCombo} COMBO!`;
      comboEl.classList.remove("hidden");
    } else {
      comboEl.classList.add("hidden");
    }

    const card = $("#quiz-card");
    card.classList.remove("shake", "perfect-glow");

    $("#quiz-item-lesson").textContent = state.quizIsRetest ? `🔥 오답 재시험 · ${w.lesson}` : w.lesson;
    $("#quiz-hanja").textContent = w.hanja;
    $("#quiz-hint-box").classList.add("hidden");
    $("#quiz-feedback").classList.add("hidden");
    $("#quiz-submit-row").classList.remove("hidden");
    state.quizAwaitingNext = false;

    const showMultiHint = $("#opt-show-multi-hint").checked;
    const multiBadge = $("#quiz-multi-badge");

    const stdWrap = $("#quiz-inputs-standard");
    const multiWrap = $("#quiz-inputs-multi");

    if (w.multiPairs && w.multiPairs.length >= 2) {
      // 음이 여러 개인 한자 (樂, 告, 易)
      stdWrap.classList.add("hidden");
      multiWrap.classList.remove("hidden");
      multiBadge.textContent = "✨ 음이 2개! 다 맞추면 Perfect!";
      multiBadge.classList.remove("hidden");
      $("#input-mp-1").value = "";
      $("#input-mp-2").value = "";
      setTimeout(() => $("#input-mp-1").focus(), 40);
    } else {
      stdWrap.classList.remove("hidden");
      multiWrap.classList.add("hidden");
      const mainInput = $("#input-answer-main");
      const guideEl = $("#quiz-input-guide");
      const labelEl = $("#label-answer-main");
      mainInput.value = "";

      const hasTwoMeanings = w.meanings && w.meanings.length >= 2;
      if (hasTwoMeanings && showMultiHint) {
        multiBadge.textContent = "✨ 뜻이 2개! 다 맞추면 Perfect!";
        multiBadge.classList.remove("hidden");
        labelEl.textContent = "뜻과 음을 입력하세요 (뜻 1개만 써도 정답, 2개 다 쓰면 Perfect!)";
        mainInput.placeholder = "예: 몸 기  또는  몸 자기 기";
        guideEl.textContent = "💡 예) '몸 기' → 정답 / '몸 자기 기' 또는 '몸, 자기 기' → ✨ Perfect!";
      } else {
        multiBadge.classList.add("hidden");
        labelEl.textContent = "뜻과 음을 띄어쓰기로 입력하세요";
        mainInput.placeholder = "예: 사내 남";
        guideEl.textContent = "예) 사내 남 · 대나무 죽 (괄호 없이 띄어쓰기!)";
      }
      setTimeout(() => mainInput.focus(), 40);
    }
  }

  // 텍스트 정규화 (공백 제거, 소문자)
  function norm(str) {
    return String(str || "")
      .trim()
      .replace(/[()[\]·ㆍ]/g, "")
      .replace(/\s+/g, "");
  }

  // 사용자가 입력한 뜻 문자열들을 토큰으로 분리
  function parseMeaningTokens(rawList) {
    const tokens = [];
    for (const raw of rawList) {
      const s = String(raw || "").trim();
      if (!s) continue;
      // 쉼표, 슬래시, 가운뎃점으로 먼저 분리
      const parts = s.split(/[,/|·ㆍ]+/).map((p) => p.trim()).filter(Boolean);
      for (const p of parts) {
        tokens.push(p);
        // 띄어쓰기로 2개 뜻을 연달아 적은 경우(예: "몸 자기")도 대비해 각 단어도 추가
        const sub = p.split(/\s+/).filter(Boolean);
        if (sub.length > 1) {
          tokens.push(...sub);
        }
      }
    }
    return tokens;
  }

  function meaningMatchesSlot(userTokens, canonicalMeaning, aliasList) {
    const candidates = new Set([norm(canonicalMeaning)]);
    if (Array.isArray(aliasList)) {
      aliasList.forEach((a) => candidates.add(norm(a)));
    }
    // 기본 동사형/관형형 어미 변형 자동 허용 (예: '알다' ↔ '알', '지킬' ↔ '지키다')
    const base = norm(canonicalMeaning);
    if (base.endsWith("다") && base.length >= 2) {
      candidates.add(base.slice(0, -1));
    }
    for (const tok of userTokens) {
      const nt = norm(tok);
      if (!nt) continue;
      if (candidates.has(nt)) return true;
      if (nt.endsWith("다") && nt.length >= 2 && candidates.has(nt.slice(0, -1))) return true;
    }
    return false;
  }

  // '사내 남', '몸 자기 기', '몸, 자기 기', '사내(남)' 등 다양한 한 칸 입력을 뜻 목록 + 음으로 파싱
  function parseCombinedMeaningSound(rawInput) {
    const cleaned = String(rawInput || "").trim();
    if (!cleaned) return { meaningTokens: [], sound: "" };

    // 1) 괄호 형태 '사내 (남)' / '몸, 자기(기)' 호환 처리
    const parenMatch = cleaned.match(/^(.+?)\s*\(([^)]+)\)\s*$/);
    if (parenMatch) {
      return {
        meaningTokens: parseMeaningTokens([parenMatch[1]]),
        sound: parenMatch[2].trim()
      };
    }

    // 2) '몸 기, 자기 기' 처럼 쉼표/슬래시로 쌍을 반복해 적은 경우 처리
    const pairChunks = cleaned.split(/[,/]+/).map((s) => s.trim()).filter(Boolean);
    if (pairChunks.length >= 2 && pairChunks.every((c) => c.split(/\s+/).length >= 2)) {
      const sounds = [];
      const meanings = [];
      for (const c of pairChunks) {
        const parts = c.split(/\s+/).filter(Boolean);
        sounds.push(parts.pop());
        meanings.push(parts.join(" "));
      }
      const uniqueSounds = new Set(sounds.map((s) => norm(s)));
      if (uniqueSounds.size === 1) {
        return {
          meaningTokens: parseMeaningTokens(meanings),
          sound: sounds[0]
        };
      }
    }

    // 3) 기본 '사내 남' / '몸 자기 기' / '몸, 자기 기' / '고기 잡을 어' 형태
    const tokens = cleaned.split(/\s+/).filter(Boolean);
    if (tokens.length === 1) {
      // 띄어쓰기 없이 1단어만 입력한 경우
      return { meaningTokens: [tokens[0]], sound: "" };
    }
    const sound = tokens[tokens.length - 1].replace(/[()[\]·ㆍ,]/g, "").trim();
    const meaningPart = tokens.slice(0, -1).join(" ");
    const meaningTokens = parseMeaningTokens([meaningPart]);
    // '고기 잡을' -> '고기잡을' 처럼 띄어 쓴 한 뜻도 통째로 매칭될 수 있게 추가
    const joinedMeaning = meaningPart.replace(/[,/|·ㆍ\s]+/g, "");
    if (joinedMeaning) meaningTokens.push(joinedMeaning);

    return { meaningTokens, sound };
  }

  function gradeQuestion(word) {
    // Case A: 음이 여러 개인 한자 (樂, 告, 易)
    if (word.multiPairs && word.multiPairs.length >= 2) {
      const raw1 = $("#input-mp-1").value.trim();
      const raw2 = $("#input-mp-2").value.trim();

      // 1번 칸에 '즐길 락, 음악 악' 처럼 한꺼번에 적은 경우도 분리 지원
      const rawEntries = [];
      if (raw1) {
        const split1 = raw1.split(/[,/]+/).map((s) => s.trim()).filter(Boolean);
        rawEntries.push(...split1);
      }
      if (raw2) {
        const split2 = raw2.split(/[,/]+/).map((s) => s.trim()).filter(Boolean);
        rawEntries.push(...split2);
      }

      const userSummary = rawEntries.join(" / ") || "(미입력)";
      const matchedPairs = new Set();

      for (const rawEntry of rawEntries) {
        const parsed = parseCombinedMeaningSound(rawEntry);
        word.multiPairs.forEach((pair, idx) => {
          if (matchedPairs.has(idx)) return;
          const soundOk = norm(parsed.sound) === norm(pair.sound);
          const meanOk = meaningMatchesSlot(parsed.meaningTokens, pair.meaning, pair.aliases);
          if (soundOk && meanOk) {
            matchedPairs.add(idx);
          }
        });
      }

      if (matchedPairs.size === word.multiPairs.length) {
        return {
          status: "perfect",
          userSummary,
          msg: "🌟 PERFECT!! 두 가지 뜻과 음을 모두 완벽하게 맞혔어요! 대단해요!"
        };
      }
      if (matchedPairs.size >= 1) {
        const missed = word.multiPairs.filter((_, i) => !matchedPairs.has(i));
        const missedTxt = missed.map((p) => `${p.meaning} ${p.sound}`).join(", ");
        return {
          status: "correct",
          userSummary,
          msg: `정답이에요! 👏 또 다른 읽기 '${missedTxt}'도 함께 외우면 다음엔 Perfect!`
        };
      }
      return {
        status: "wrong",
        userSummary,
        msg: "아쉬워요! '즐길 락'처럼 뜻과 음을 띄어쓰기로 입력해보세요."
      };
    }

    // Case B: 일반 한자 & 뜻이 2개인 한자 ('사내 남', '몸 기', '몸 자기 기')
    const rawMain = $("#input-answer-main").value.trim();
    const userSummary = rawMain || "(미입력)";
    const parsed = parseCombinedMeaningSound(rawMain);

    const soundOk =
      Boolean(parsed.sound) &&
      (norm(parsed.sound) === norm(word.sound) || (word.hanja === "不" && norm(parsed.sound) === "부"));

    const matchedSlots = [];
    const missedMeanings = [];
    word.meanings.forEach((meaning, idx) => {
      const aliasList = word.aliases ? word.aliases[idx] : null;
      if (meaningMatchesSlot(parsed.meaningTokens, meaning, aliasList)) {
        matchedSlots.push(meaning);
      } else {
        missedMeanings.push(meaning);
      }
    });

    if (!soundOk || matchedSlots.length === 0) {
      let reason = "뜻과 음을 띄어쓰기로 입력해보세요! (예: 사내 남)";
      if (!parsed.sound && rawMain) reason = "뜻과 음 사이에 띄어쓰기를 한 칸 넣어주세요! (예: 사내 남)";
      else if (soundOk && matchedSlots.length === 0) reason = "음은 맞았는데 뜻이 아쉬워요!";
      else if (!soundOk && matchedSlots.length > 0) reason = "뜻은 맞았는데 음이 아쉬워요!";
      return { status: "wrong", userSummary, msg: reason };
    }

    if (word.meanings.length >= 2) {
      if (matchedSlots.length === word.meanings.length) {
        return {
          status: "perfect",
          userSummary,
          msg: "🌟 PERFECT!! 뜻 2개를 모두 맞혔어요! 진짜 실력자네요! 👏👏"
        };
      }
      return {
        status: "correct",
        userSummary,
        msg: `정답이에요! 👏 다른 뜻 '${missedMeanings.join(", ")}'까지 함께 '${word.meanings.join(" ")} ${word.sound}'로 쓰면 다음엔 Perfect!`
      };
    }

    return {
      status: "correct",
      userSummary,
      msg: state.quizCombo >= 3 ? `정답! 🔥 ${state.quizCombo + 1}연속 정답 중!` : "정답이에요! 잘했어요! 👏"
    };
  }

  function handleQuizSubmit(e) {
    e.preventDefault();
    if (state.quizAwaitingNext) {
      nextQuestion();
      return;
    }

    const word = state.quizQueue[state.quizIndex];
    const result = gradeQuestion(word);

    state.quizAwaitingNext = true;
    $("#quiz-submit-row").classList.add("hidden");

    const fb = $("#quiz-feedback");
    const badge = $("#feedback-badge");
    const card = $("#quiz-card");

    fb.classList.remove("hidden");
    badge.className = "feedback-badge";

    if (result.status === "perfect") {
      state.quizCorrect++;
      state.quizPerfect++;
      state.quizCombo++;
      state.quizScore += 150 + state.quizCombo * 15;
      badge.classList.add("perfect");
      badge.textContent = "✨ PERFECT!! ✨";
      card.classList.add("perfect-glow");
      playTone("perfect");
      launchConfetti();
      markWrongResolvedIfExists(word);
    } else if (result.status === "correct") {
      state.quizCorrect++;
      state.quizCombo++;
      state.quizScore += 100 + state.quizCombo * 10;
      badge.classList.add("ok");
      badge.textContent = "⭕ 정답!";
      playTone("correct");
      markWrongResolvedIfExists(word);
    } else {
      state.quizCombo = 0;
      state.quizWrongItems.push({ word, userSummary: result.userSummary });
      badge.classList.add("bad");
      badge.textContent = "❌ 아쉬워요 (오답 노트 저장됨)";
      card.classList.add("shake");
      playTone("wrong");
      recordWrongWord(word, result.userSummary);
    }

    $("#quiz-score").textContent = String(state.quizScore);
    $("#feedback-msg").textContent = result.msg;
    $("#feedback-answer").textContent = `정답: ${word.hanja} — ${formatWordAnswer(word)}`;
    $("#feedback-tip").textContent = word.tip
      ? `💡 암기 팁: ${word.tip}`
      : word.idiom
      ? `📜 관련 성어: ${word.idiom}`
      : "💡 뜻과 음을 입으로 3번 소리 내어 읽어보세요!";

    const isLast = state.quizIndex === state.quizQueue.length - 1;
    $("#btn-next-question").textContent = isLast ? "결과 확인하기 🏆" : "다음 문제 ▶";
    setTimeout(() => $("#btn-next-question").focus(), 40);
  }

  function nextQuestion() {
    if (state.quizIndex < state.quizQueue.length - 1) {
      state.quizIndex++;
      renderCurrentQuestion();
    } else {
      finishQuiz();
    }
  }

  function finishQuiz() {
    state.quizActive = false;
    $("#quiz-play-view").classList.add("hidden");
    $("#quiz-result-view").classList.remove("hidden");

    const total = state.quizQueue.length;
    const acc = Math.round((state.quizCorrect / total) * 100);

    let grade = "C";
    let title = "좋은 연습이었어요! 오답 재시험으로 완벽 마스터!";
    if (acc === 100) {
      grade = "S";
      title = "만점 달성!! 한자 마스터 인정! 🏆";
      launchConfetti();
    } else if (acc >= 85) {
      grade = "A";
      title = "아주 훌륭해요! 거의 다 외웠어요! 🎉";
    } else if (acc >= 65) {
      grade = "B";
      title = "잘하고 있어요! 틀린 것만 한 번 더 복습해봐요!";
    }

    $("#result-grade").textContent = grade;
    $("#result-title").textContent = title;
    $("#result-subtitle").textContent = `총 ${total}문제 중 ${state.quizCorrect}문제 정답 (정답률 ${acc}%)`;
    $("#res-correct").textContent = String(state.quizCorrect);
    $("#res-perfect").textContent = String(state.quizPerfect);
    $("#res-wrong").textContent = String(state.quizWrongItems.length);
    $("#res-score").textContent = String(state.quizScore);

    const wrongWrap = $("#result-wrong-list-wrap");
    const wrongList = $("#result-wrong-list");
    const retestBtn = $("#btn-retest-session-wrong");

    if (state.quizWrongItems.length > 0) {
      wrongWrap.classList.remove("hidden");
      retestBtn.classList.remove("hidden");
      retestBtn.textContent = `🔥 방금 틀린 ${state.quizWrongItems.length}문제 바로 재시험!`;
      wrongList.innerHTML = state.quizWrongItems
        .map(
          ({ word, userSummary }) => `
        <div class="mini-wrong-item">
          <div><span class="ch">${escapeHtml(word.hanja)}</span><strong>${escapeHtml(formatWordAnswer(word))}</strong></div>
          <span class="muted small">내 답: ${escapeHtml(userSummary)}</span>
        </div>`
        )
        .join("");
    } else {
      wrongWrap.classList.add("hidden");
      retestBtn.classList.add("hidden");
    }
  }

  // ----------------- 3. 오답 노트 기록 & 재시험 -----------------
  function recordWrongWord(word, userAnswer = "(연습장 체크)") {
    const key = canonicalKey(word);
    const prev = state.wrongMap[key];
    const now = new Date().toISOString();
    const entry = {
      key,
      wordId: word.id,
      hanja: word.hanja,
      lesson: word.lesson,
      correctAnswer: formatWordAnswer(word),
      lastUserAnswer: userAnswer,
      wrongCount: (prev ? prev.wrongCount : 0) + 1,
      lastWrongAt: now,
      resolved: false
    };
    state.wrongMap[key] = entry;
    saveWrongMap();

    // 구글 시트 실시간 기록 (비동기)
    postToSheet({ action: "logWrong", entry });
  }

  function markWrongResolvedIfExists(word) {
    const key = canonicalKey(word);
    const prev = state.wrongMap[key];
    if (prev && !prev.resolved) {
      prev.resolved = true;
      saveWrongMap();
      postToSheet({ action: "resolveWrong", key, hanja: word.hanja });
      if (state.quizIsRetest) {
        showToast(`🎉 '${word.hanja}' 오답 정복 완료!`);
      }
    }
  }

  function updateWrongBadges() {
    const count = getUnresolvedWrongList().length;
    const navBadge = $("#nav-wrong-badge");
    const quizBadge = $("#quiz-wrong-badge");
    const bigCount = $("#wrong-total-count");

    if (navBadge) {
      navBadge.textContent = String(count);
      navBadge.classList.toggle("hidden", count === 0);
    }
    if (quizBadge) quizBadge.textContent = String(count);
    if (bigCount) bigCount.textContent = String(count);
  }

  function renderWrongList() {
    updateWrongBadges();
    const container = $("#wrong-list-container");
    const showResolved = state.wrongFilter === "resolved";
    let items = Object.values(state.wrongMap).filter((item) => Boolean(item.resolved) === showResolved);

    if (state.wrongSort === "count") {
      items.sort((a, b) => b.wrongCount - a.wrongCount);
    } else if (state.wrongSort === "recent") {
      items.sort((a, b) => new Date(b.lastWrongAt) - new Date(a.lastWrongAt));
    } else {
      items.sort((a, b) => String(a.lesson).localeCompare(String(b.lesson), "ko"));
    }

    if (!items.length) {
      container.innerHTML = showResolved
        ? `<div class="empty-state"><div class="emoji">🌱</div><p>아직 정복 완료한 오답이 없어요. 오답 재시험에 도전해보세요!</p></div>`
        : `<div class="empty-state"><div class="emoji">🎉</div><p>미해결 오답이 하나도 없어요! 완벽합니다!</p></div>`;
      return;
    }

    container.innerHTML = items
      .map((item) => {
        const w = findWordByKeyOrId(item.key, item.wordId);
        const dateStr = item.lastWrongAt ? new Date(item.lastWrongAt).toLocaleDateString("ko-KR") : "";
        return `
        <div class="wrong-card">
          <div class="wrong-char-box" data-key="${escapeHtml(item.key)}" title="클릭해서 따라 쓰기 연습">${escapeHtml(item.hanja)}</div>
          <div class="wrong-info">
            <div class="wrong-title-row">
              <span class="lesson-pill">${escapeHtml(item.lesson)}</span>
              <span class="wrong-answer">${escapeHtml(item.correctAnswer)}</span>
              <span class="wrong-count-pill">${item.wrongCount}회 오답</span>
            </div>
            <div class="wrong-meta">최근 오답: ${escapeHtml(item.lastUserAnswer)} · ${dateStr}</div>
            ${w && w.tip ? `<div class="wrong-tip-line">💡 ${escapeHtml(w.tip)}</div>` : ""}
          </div>
          <div class="wrong-card-actions">
            ${
              showResolved
                ? `<button class="small-btn btn-reopen-wrong" data-key="${escapeHtml(item.key)}">다시 복습</button>`
                : `<button class="small-btn btn-resolve-wrong" data-key="${escapeHtml(item.key)}">정복 ✅</button>`
            }
            <button class="mini-link danger btn-delete-wrong" data-key="${escapeHtml(item.key)}">삭제</button>
          </div>
        </div>`;
      })
      .join("");

    container.querySelectorAll(".wrong-char-box").forEach((el) => {
      el.addEventListener("click", () => {
        const entry = state.wrongMap[el.dataset.key];
        const w = findWordByKeyOrId(entry.key, entry.wordId);
        if (w) openHanjaModal([w], 0);
      });
    });

    container.querySelectorAll(".btn-resolve-wrong").forEach((btn) => {
      btn.addEventListener("click", () => {
        const entry = state.wrongMap[btn.dataset.key];
        if (!entry) return;
        entry.resolved = true;
        saveWrongMap();
        postToSheet({ action: "resolveWrong", key: entry.key, hanja: entry.hanja });
        renderWrongList();
        showToast("정복 완료로 옮겼어요! 🎉");
      });
    });

    container.querySelectorAll(".btn-reopen-wrong").forEach((btn) => {
      btn.addEventListener("click", () => {
        const entry = state.wrongMap[btn.dataset.key];
        if (!entry) return;
        entry.resolved = false;
        saveWrongMap();
        renderWrongList();
      });
    });

    container.querySelectorAll(".btn-delete-wrong").forEach((btn) => {
      btn.addEventListener("click", () => {
        delete state.wrongMap[btn.dataset.key];
        saveWrongMap();
        renderWrongList();
      });
    });
  }

  function startRetestAllWrong() {
    const unresolved = getUnresolvedWrongList();
    if (!unresolved.length) {
      showToast("틀린 한자가 없어요! 먼저 퀴즈 게임을 풀어보세요.");
      return;
    }
    const words = unresolved
      .map((item) => {
        const found = findWordByKeyOrId(item.key, item.wordId);
        if (found) return found;
        // 커스텀 삭제 등으로 못 찾은 경우 복원 (구형 '사내(남)' / 신형 '사내 남' / '몸, 자기 · 기' 모두 호환)
        const parsed = parseCombinedMeaningSound(item.correctAnswer.replace("·", " "));
        return {
          id: item.wordId || item.key,
          lesson: item.lesson || "복습",
          hanja: item.hanja,
          meanings: parsed.meaningTokens.length ? parsed.meaningTokens : [item.correctAnswer],
          sound: parsed.sound || "",
          tip: ""
        };
      })
      .filter(Boolean);

    startQuiz(words, true);
  }

  // ----------------- 4. 단어 추가 & 관리 탭 -----------------
  function renderManageTab() {
    $("#input-user-name").value = state.userName;
    $("#input-api-url").value = state.apiUrl;
    $("#header-user-name").textContent = state.userName;
    updateShareUrlInput();

    // 단원 datalist 채우기
    const dl = $("#lesson-datalist");
    dl.innerHTML = getAllLessons()
      .map((l) => `<option value="${escapeHtml(l.id)}"></option>`)
      .join("");

    // 추가한 단어 목록
    const wrap = $("#custom-words-wrap");
    const list = $("#custom-words-list");
    $("#custom-words-count").textContent = String(state.customWords.length);

    if (!state.customWords.length) {
      wrap.classList.add("hidden");
    } else {
      wrap.classList.remove("hidden");
      list.innerHTML = state.customWords
        .map(
          (w) => `
        <div class="custom-word-row">
          <div>
            <span class="lesson-pill">${escapeHtml(w.lesson)}</span>
            <strong style="font-family:var(--font-hanja);font-size:18px;margin:0 6px;">${escapeHtml(w.hanja)}</strong>
            <span>${escapeHtml(formatWordAnswer(w))}</span>
          </div>
          <button type="button" class="mini-link danger btn-del-custom" data-id="${escapeHtml(w.id)}">삭제</button>
        </div>`
        )
        .join("");

      list.querySelectorAll(".btn-del-custom").forEach((btn) => {
        btn.addEventListener("click", () => {
          state.customWords = state.customWords.filter((w) => w.id !== btn.dataset.id);
          saveCustomWords();
          refreshAllViews();
          showToast("추가한 단어를 삭제했어요.");
        });
      });
    }
  }

  async function addNewWordObj(wordObj) {
    state.customWords.push(wordObj);
    state.selectedQuizLessons.add(wordObj.lesson);
    saveCustomWords();
    refreshAllViews();

    if (state.apiUrl) {
      await postToSheet({ action: "addWord", word: wordObj });
    }
  }

  function refreshAllViews() {
    $("#header-user-name").textContent = state.userName;
    updateWrongBadges();
    renderStudyView();
    if (!state.quizActive) renderQuizSetup();
    renderWrongList();
    renderManageTab();
  }

  // ----------------- 이벤트 바인딩 -----------------
  function bindEvents() {
    // 하단 네비게이션
    $$(".nav-item").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    // 상단 사용자 버튼 / 공유 버튼
    $("#btn-user-pill").addEventListener("click", () => {
      const name = prompt("학습자 이름(닉네임)을 입력하세요 (구글 시트 오답 기록에 표시됩니다):", state.userName);
      if (name && name.trim()) {
        state.userName = name.trim();
        localStorage.setItem(LS_USER_NAME, state.userName);
        $("#header-user-name").textContent = state.userName;
        $("#input-user-name").value = state.userName;
        showToast(`'${state.userName}'님 환영해요! 🙌`);
        if (state.apiUrl) syncFromSheet(true);
      }
    });

    $("#btn-share-top").addEventListener("click", () => {
      const url = buildShareUrl();
      if (navigator.share && window.location.protocol.startsWith("http")) {
        navigator.share({
          title: "솔빛중 2학년 한자 마스터",
          text: "한자 외우기 연습장 + 뜻·음 맞추기 게임 같이 해봐요!",
          url
        }).catch(() => {});
      } else {
        copyText(url, "카카오톡 공유용 링크가 복사됐어요! 💬");
      }
    });

    // 상단 암기 팁 토글
    $("#btn-toggle-tips").addEventListener("click", () => {
      const body = $("#study-tips-body");
      const open = body.classList.toggle("hidden");
      $("#btn-toggle-tips").setAttribute("aria-expanded", String(!open));
      $("#tips-chevron").textContent = open ? "▼" : "▲";
    });

    // 연습장 보기 모드 전환
    $$(".seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        $$(".seg-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        state.studyMode = btn.dataset.studyMode;
        renderStudyView();
      });
    });

    // 연습장 검색 & 가리기 토글
    $("#study-search").addEventListener("input", (e) => {
      state.studySearch = e.target.value;
      renderStudyView();
    });

    $("#btn-hide-meaning").addEventListener("click", (e) => {
      state.hideMeaning = !state.hideMeaning;
      e.currentTarget.classList.toggle("active", state.hideMeaning);
      renderStudyView();
    });

    $("#btn-hide-hanja").addEventListener("click", (e) => {
      state.hideHanja = !state.hideHanja;
      e.currentTarget.classList.toggle("active", state.hideHanja);
      renderStudyView();
    });

    $("#btn-only-tips").addEventListener("click", (e) => {
      state.onlyMulti = !state.onlyMulti;
      e.currentTarget.classList.toggle("active", state.onlyMulti);
      renderStudyView();
    });

    // 플래시카드 이벤트
    $("#flashcard-card").addEventListener("click", () => {
      state.fcFlipped = !state.fcFlipped;
      renderFlashcard();
    });

    $("#btn-fc-shuffle").addEventListener("click", () => {
      state.fcList = shuffle(state.fcList);
      state.fcIndex = 0;
      state.fcFlipped = false;
      renderFlashcard();
      showToast("카드를 섞었어요! 🔀");
    });

    $("#btn-fc-prev").addEventListener("click", () => {
      if (!state.fcList.length) return;
      state.fcIndex = (state.fcIndex - 1 + state.fcList.length) % state.fcList.length;
      state.fcFlipped = false;
      renderFlashcard();
    });

    $("#btn-fc-next").addEventListener("click", () => {
      if (!state.fcList.length) return;
      state.fcIndex = (state.fcIndex + 1) % state.fcList.length;
      state.fcFlipped = false;
      renderFlashcard();
    });

    $("#btn-fc-wrong").addEventListener("click", () => {
      const w = state.fcList[state.fcIndex];
      if (!w) return;
      recordWrongWord(w, "(플래시카드 헷갈림)");
      showToast(`'${w.hanja}' 오답 노트에 담았어요! 📝`);
      state.fcIndex = (state.fcIndex + 1) % state.fcList.length;
      state.fcFlipped = false;
      renderFlashcard();
    });

    // 상세/쓰기 모달 이벤트
    $("#btn-close-modal").addEventListener("click", () => $("#hanja-modal").classList.add("hidden"));
    $("#hanja-modal").addEventListener("click", (e) => {
      if (e.target === $("#hanja-modal")) $("#hanja-modal").classList.add("hidden");
    });
    $("#btn-clear-canvas").addEventListener("click", clearWritePad);
    $("#btn-toggle-guide").addEventListener("click", () => {
      state.showWriteGuide = !state.showWriteGuide;
      $("#canvas-guide-char").style.opacity = state.showWriteGuide ? "1" : "0";
    });
    $("#btn-modal-prev").addEventListener("click", () => {
      if (!state.modalList.length) return;
      state.modalIndex = (state.modalIndex - 1 + state.modalList.length) % state.modalList.length;
      renderModalContent();
    });
    $("#btn-modal-next").addEventListener("click", () => {
      if (!state.modalList.length) return;
      state.modalIndex = (state.modalIndex + 1) % state.modalList.length;
      renderModalContent();
    });
    $("#btn-modal-wrong").addEventListener("click", () => {
      const w = state.modalList[state.modalIndex];
      if (!w) return;
      recordWrongWord(w, "(연습장 별표 추가)");
      showToast(`'${w.hanja}' 오답 노트에 추가했어요! ⭐`);
    });

    // 퀴즈 설정 이벤트
    $("#btn-quiz-select-all").addEventListener("click", () => {
      getAllLessons().forEach((l) => state.selectedQuizLessons.add(l.id));
      renderQuizSetup();
    });
    $("#btn-quiz-clear-all").addEventListener("click", () => {
      state.selectedQuizLessons.clear();
      renderQuizSetup();
    });
    $("#btn-quiz-select-wrong").addEventListener("click", startRetestAllWrong);
    $("#btn-start-quiz").addEventListener("click", () => startQuiz(null, false));

    // 퀴즈 진행 이벤트
    $("#quiz-form").addEventListener("submit", handleQuizSubmit);
    $("#btn-next-question").addEventListener("click", nextQuestion);
    $("#btn-quit-quiz").addEventListener("click", () => {
      state.quizActive = false;
      $("#quiz-play-view").classList.add("hidden");
      $("#quiz-setup-view").classList.remove("hidden");
      renderQuizSetup();
    });

    $("#btn-show-hint").addEventListener("click", () => {
      const w = state.quizQueue[state.quizIndex];
      if (!w) return;
      const box = $("#quiz-hint-box");
      const maskSound = (txt) => (w.sound ? String(txt).split(w.sound).join("○") : String(txt));
      const hintParts = [];
      if (w.idiom) hintParts.push(`📜 관련 성어·단어: ${maskSound(w.idiom)}`);
      if (w.tip) hintParts.push(`💡 힌트: ${maskSound(w.tip)}`);
      if (!hintParts.length) hintParts.push(`단원: ${w.lesson} · 찬찬히 떠올려보세요!`);
      box.innerHTML = hintParts.map((h) => `<div>${escapeHtml(h)}</div>`).join("");
      box.classList.remove("hidden");
    });

    // 다음자 1번 칸에서 Enter 누르면 2번 칸이 비어 있어도 바로 제출 가능 (간편 UX)

    // 퀴즈 결과 버튼들
    $("#btn-retest-session-wrong").addEventListener("click", () => {
      const wrongWords = state.quizWrongItems.map((x) => x.word);
      if (wrongWords.length) startQuiz(wrongWords, true);
    });
    $("#btn-back-to-setup").addEventListener("click", () => {
      $("#quiz-result-view").classList.add("hidden");
      $("#quiz-setup-view").classList.remove("hidden");
      renderQuizSetup();
    });
    $("#btn-share-result").addEventListener("click", () => {
      const total = state.quizQueue.length;
      const url = buildShareUrl();
      const text = `📖 솔빛중 2학년 한자 퀴즈 결과!\n${state.userName}: ${state.quizCorrect}/${total} 정답 (🌟 Perfect ${state.quizPerfect}회 · ${state.quizScore}점)\n너도 도전해봐! 👉 ${url}`;
      copyText(text, "카카오톡 공유 메시지가 복사됐어요! 붙여넣기 하세요 💬");
    });

    // 오답 노트 이벤트
    $("#btn-retest-all-wrong").addEventListener("click", startRetestAllWrong);
    $("#btn-sync-wrong-sheet").addEventListener("click", () => {
      if (!state.apiUrl) {
        showToast("먼저 '추가·연동' 탭에서 구글 시트 URL을 연결해주세요!");
        switchTab("manage");
        return;
      }
      syncFromSheet(false);
    });

    $$(".seg-sm-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        $$(".seg-sm-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        state.wrongFilter = btn.dataset.wrongFilter;
        renderWrongList();
      });
    });

    $("#wrong-sort").addEventListener("change", (e) => {
      state.wrongSort = e.target.value;
      renderWrongList();
    });

    // 관리 & 구글 시트 연동 이벤트
    $("#btn-copy-share-url").addEventListener("click", () => {
      copyText(buildShareUrl(), "카카오톡 공유용 링크가 복사됐어요! 💬");
    });

    $("#btn-native-share").addEventListener("click", () => {
      if (navigator.share) {
        navigator.share({
          title: "솔빛중 2학년 한자 마스터",
          text: "한자 연습장 & 뜻·음 맞추기 게임!",
          url: buildShareUrl()
        }).catch(() => {});
      }
    });

    $("#btn-save-user").addEventListener("click", () => {
      const val = $("#input-user-name").value.trim();
      if (!val) return showToast("이름을 입력해주세요.");
      state.userName = val;
      localStorage.setItem(LS_USER_NAME, val);
      $("#header-user-name").textContent = val;
      showToast(`학습자 이름이 '${val}'(으)로 저장됐어요!`);
      if (state.apiUrl) syncFromSheet(true);
    });

    $("#btn-connect-sheet").addEventListener("click", async () => {
      const url = $("#input-api-url").value.trim();
      if (!url) {
        state.apiUrl = "";
        localStorage.removeItem(LS_API_URL);
        updateConnectionUI(false);
        showToast("구글 시트 연결을 해제하고 로컬 모드로 전환했어요.");
        return;
      }
      if (!url.startsWith("https://script.google.com/")) {
        showToast("https://script.google.com/... 형태의 웹 앱 URL을 입력해주세요.");
        return;
      }
      state.apiUrl = url;
      localStorage.setItem(LS_API_URL, url);
      showToast("구글 시트에 연결하는 중...");
      await syncFromSheet(false);
    });

    $("#btn-push-local-to-sheet").addEventListener("click", async () => {
      if (!state.apiUrl) {
        return showToast("먼저 구글 Apps Script 웹 앱 URL을 입력하고 연결해주세요!");
      }
      showToast("로컬 데이터를 구글 시트로 올리는 중...");
      const res = await postToSheet({
        action: "bulkUpload",
        words: state.customWords,
        wrongs: Object.values(state.wrongMap)
      });
      if (res && res.ok) {
        showToast("구글 시트에 안전하게 저장됐어요! ☁️");
      } else {
        showToast("업로드 실패: 웹 앱 URL과 권한을 확인해주세요.");
      }
    });

    $("#btn-open-gas-guide").addEventListener("click", () => $("#gas-guide-modal").classList.remove("hidden"));
    $("#btn-close-gas-modal").addEventListener("click", () => $("#gas-guide-modal").classList.add("hidden"));
    $("#gas-guide-modal").addEventListener("click", (e) => {
      if (e.target === $("#gas-guide-modal")) $("#gas-guide-modal").classList.add("hidden");
    });

    // 새 단어 1개 추가
    $("#add-word-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const lesson = $("#new-lesson").value.trim() || "추가 단원";
      const hanja = $("#new-hanja").value.trim();
      const meanings = $("#new-meanings").value
        .split(/[,/·]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const sound = $("#new-sound").value.trim();
      const tip = $("#new-tip").value.trim();
      const idiom = $("#new-idiom").value.trim();

      if (!hanja || !meanings.length || !sound) {
        return showToast("한자, 뜻, 음을 모두 입력해주세요!");
      }

      const wordObj = {
        id: `custom-${Date.now()}`,
        lesson,
        hanja,
        meanings,
        sound,
        tip,
        idiom
      };
      await addNewWordObj(wordObj);
      e.target.reset();
      $("#new-lesson").value = lesson;
      showToast(`'${hanja} (${meanings.join(", ")} ${sound})' 단어가 추가됐어요! ➕`);
    });

    // 여러 단어 일괄 추가
    $("#btn-bulk-add").addEventListener("click", async () => {
      const raw = $("#bulk-words-input").value.trim();
      if (!raw) return showToast("추가할 단어를 한 줄씩 입력해주세요.");
      const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      let added = 0;

      for (const line of lines) {
        const parts = line.split(/[|\t]+/).map((p) => p.trim());
        if (parts.length < 4) continue;
        const [lesson, hanja, meaningStr, sound, tip = "", idiom = ""] = parts;
        const meanings = meaningStr.split(/[,/·]+/).map((s) => s.trim()).filter(Boolean);
        if (!hanja || !meanings.length || !sound) continue;
        await addNewWordObj({
          id: `custom-${Date.now()}-${added}`,
          lesson: lesson || "추가 단원",
          hanja,
          meanings,
          sound,
          tip,
          idiom
        });
        added++;
      }

      if (added > 0) {
        $("#bulk-words-input").value = "";
        showToast(`${added}개 한자가 한꺼번에 추가됐어요! 🎉`);
      } else {
        showToast("형식을 확인해주세요: 단원 | 한자 | 뜻 | 음 | 팁");
      }
    });

    // 백업 JSON 내보내기 / 불러오기 / CSV 받기
    $("#btn-export-json").addEventListener("click", () => {
      const blob = new Blob(
        [JSON.stringify({ customWords: state.customWords, wrongMap: state.wrongMap, userName: state.userName }, null, 2)],
        { type: "application/json" }
      );
      downloadBlob(blob, `hanja-backup-${new Date().toISOString().slice(0, 10)}.json`);
      showToast("백업 파일을 저장했어요! 💾");
    });

    $("#input-import-json").addEventListener("change", (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const data = JSON.parse(reader.result);
          if (Array.isArray(data.customWords)) state.customWords = data.customWords;
          if (data.wrongMap && typeof data.wrongMap === "object") state.wrongMap = data.wrongMap;
          saveCustomWords();
          saveWrongMap();
          refreshAllViews();
          showToast("백업 데이터를 불러왔어요! ✅");
        } catch (_) {
          showToast("올바른 JSON 백업 파일이 아니에요.");
        }
      };
      reader.readAsText(file);
    });

    $("#btn-download-csv").addEventListener("click", () => {
      const header = ["id", "lesson", "hanja", "meanings", "sound", "tip", "idiom"];
      const rows = getAllWords().map((w) => [
        w.id,
        w.lesson,
        w.hanja,
        (w.meanings || []).join(", "),
        w.sound,
        w.tip || "",
        w.idiom || ""
      ]);
      const csv = "\uFEFF" + [header, ...rows]
        .map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(","))
        .join("\r\n");
      downloadBlob(new Blob([csv], { type: "text/csv;charset=utf-8" }), "hanja-words.csv");
      showToast("전체 한자 CSV 파일을 내려받았어요! 📄");
    });
  }

  function downloadBlob(blob, filename) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  // ----------------- 초기화 -----------------
  function init() {
    loadLocalState();
    setupWritePad();
    bindEvents();
    refreshAllViews();
    updateConnectionUI(false);

    if (state.apiUrl) {
      syncFromSheet(true);
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
