/**
 * 솔빛중 2학년 한자 마스터 — 구글 시트 연동 Apps Script
 *
 * [3분 설치 방법]
 * 1. https://sheets.new 에서 새 구글 스프레드시트를 만듭니다.
 * 2. 상단 메뉴 [확장 프로그램] > [Apps Script] 를 엽니다.
 * 3. 기존 코드를 지우고 이 파일의 내용을 전부 붙여넣은 뒤 저장(Ctrl+S)합니다.
 * 4. 우측 상단 [배포] > [새 배포] 클릭:
 *    - 유형 선택: 웹 앱
 *    - 다음 사용자 권한으로 실행: 나
 *    - 액세스 권한이 있는 사용자: 모든 사용자
 * 5. 배포 후 나오는 [웹 앱 URL] (https://script.google.com/macros/s/.../exec)을
 *    한자 앱의 [추가·연동] 탭에 붙여넣고 저장하면 끝!
 *
 * 💡 이후 구글 시트의 [단어장] 탭 맨 아래 줄에 새 한자(단원, 한자, 뜻, 음, 팁)를
 *    추가하기만 해도 앱에서 자동으로 새 단어가 나타납니다!
 */

const SHEET_WORDS = "단어장";
const SHEET_WRONG = "오답기록";
const SHEET_LOG = "오답이력";

function ensureSheets_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  let wordsSheet = ss.getSheetByName(SHEET_WORDS);
  if (!wordsSheet) {
    wordsSheet = ss.insertSheet(SHEET_WORDS);
    wordsSheet.appendRow(["id", "단원", "한자", "뜻(쉼표구분)", "음", "암기팁", "관련성어"]);
    styleHeader_(wordsSheet, "#C84B31");
    // 예시 안내 1행 (원하면 삭제해도 됩니다)
    wordsSheet.setColumnWidths(1, 7, 130);
    wordsSheet.setColumnWidth(6, 260);
  }

  let wrongSheet = ss.getSheetByName(SHEET_WRONG);
  if (!wrongSheet) {
    wrongSheet = ss.insertSheet(SHEET_WRONG);
    wrongSheet.appendRow(["key", "학습자", "단원", "한자", "정답", "최근내답", "틀린횟수", "해결여부", "최근오답시각"]);
    styleHeader_(wrongSheet, "#1E293B");
    wrongSheet.setColumnWidths(1, 9, 120);
  }

  let logSheet = ss.getSheetByName(SHEET_LOG);
  if (!logSheet) {
    logSheet = ss.insertSheet(SHEET_LOG);
    logSheet.appendRow(["시각", "학습자", "단원", "한자", "정답", "내답", "구분"]);
    styleHeader_(logSheet, "#475569");
  }

  return { wordsSheet, wrongSheet, logSheet };
}

function styleHeader_(sheet, bgHex) {
  const range = sheet.getRange(1, 1, 1, sheet.getLastColumn());
  range.setBackground(bgHex);
  range.setFontColor("#FFFFFF");
  range.setFontWeight("bold");
  sheet.setFrozenRows(1);
}

function jsonOut_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// 앱에서 최신 단어장 + 내 오답기록 불러오기 (GET)
function doGet(e) {
  try {
    const { wordsSheet, wrongSheet } = ensureSheets_();
    const user = (e && e.parameter && e.parameter.user) ? String(e.parameter.user).trim() : "";

    // 1. 단어장 읽기 (시트에 사용자가 직접 추가한 행 포함)
    const words = [];
    const wLast = wordsSheet.getLastRow();
    if (wLast >= 2) {
      const rows = wordsSheet.getRange(2, 1, wLast - 1, 7).getValues();
      rows.forEach((r, idx) => {
        const lesson = String(r[1] || "").trim();
        const hanja = String(r[2] || "").trim();
        const meaningRaw = String(r[3] || "").trim();
        const sound = String(r[4] || "").trim();
        if (!hanja || !meaningRaw || !sound) return;
        const id = String(r[0] || "").trim() || ("sheet-" + (idx + 2) + "-" + hanja);
        words.push({
          id: id,
          lesson: lesson || "추가 단원",
          hanja: hanja,
          meanings: meaningRaw.split(/[,/·]+/).map((s) => s.trim()).filter(Boolean),
          sound: sound,
          tip: String(r[5] || "").trim(),
          idiom: String(r[6] || "").trim()
        });
      });
    }

    // 2. 오답기록 읽기 (학습자 이름 필터, 이름 미지정 시 전체)
    const wrongs = [];
    const wrLast = wrongSheet.getLastRow();
    if (wrLast >= 2) {
      const rows = wrongSheet.getRange(2, 1, wrLast - 1, 9).getValues();
      rows.forEach((r) => {
        const rowUser = String(r[1] || "").trim();
        if (user && rowUser && rowUser !== user) return;
        const key = String(r[0] || "").trim();
        const hanja = String(r[3] || "").trim();
        if (!key || !hanja) return;
        wrongs.push({
          key: key,
          userName: rowUser,
          lesson: String(r[2] || "").trim(),
          hanja: hanja,
          correctAnswer: String(r[4] || "").trim(),
          lastUserAnswer: String(r[5] || "").trim(),
          wrongCount: Number(r[6]) || 1,
          resolved: r[7] === true || String(r[7]).toUpperCase() === "TRUE" || String(r[7]) === "정복",
          lastWrongAt: r[8] ? new Date(r[8]).toISOString() : new Date().toISOString()
        });
      });
    }

    return jsonOut_({ ok: true, words: words, wrongs: wrongs });
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err) });
  }
}

// 앱에서 오답 기록 / 정복 처리 / 새 단어 추가 저장 (POST)
function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const body = JSON.parse(e.postData.contents || "{}");
    const action = body.action;
    const userName = String(body.userName || "학습자").trim();
    const { wordsSheet, wrongSheet, logSheet } = ensureSheets_();

    if (action === "logWrong" && body.entry) {
      upsertWrong_(wrongSheet, userName, body.entry);
      logSheet.appendRow([
        new Date(),
        userName,
        body.entry.lesson || "",
        body.entry.hanja || "",
        body.entry.correctAnswer || "",
        body.entry.lastUserAnswer || "",
        "오답"
      ]);
      return jsonOut_({ ok: true });
    }

    if (action === "resolveWrong" && body.key) {
      resolveWrong_(wrongSheet, userName, body.key);
      logSheet.appendRow([
        new Date(),
        userName,
        "",
        body.hanja || "",
        "",
        "",
        "오답 정복!"
      ]);
      return jsonOut_({ ok: true });
    }

    if (action === "addWord" && body.word) {
      upsertWord_(wordsSheet, body.word);
      return jsonOut_({ ok: true });
    }

    if (action === "bulkUpload") {
      if (Array.isArray(body.words)) {
        body.words.forEach((w) => upsertWord_(wordsSheet, w));
      }
      if (Array.isArray(body.wrongs)) {
        body.wrongs.forEach((entry) => upsertWrong_(wrongSheet, userName, entry));
      }
      return jsonOut_({ ok: true });
    }

    return jsonOut_({ ok: false, error: "Unknown action" });
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

function upsertWrong_(sheet, userName, entry) {
  const last = sheet.getLastRow();
  const key = String(entry.key || "");
  if (last >= 2) {
    const rows = sheet.getRange(2, 1, last - 1, 9).getValues();
    for (let i = 0; i < rows.length; i++) {
      if (String(rows[i][0]) === key && String(rows[i][1]) === userName) {
        const newCount = Math.max((Number(rows[i][6]) || 0) + 1, Number(entry.wrongCount) || 1);
        sheet.getRange(i + 2, 3, 1, 7).setValues([[
          entry.lesson || rows[i][2],
          entry.hanja || rows[i][3],
          entry.correctAnswer || rows[i][4],
          entry.lastUserAnswer || "",
          newCount,
          Boolean(entry.resolved),
          new Date()
        ]]);
        return;
      }
    }
  }
  sheet.appendRow([
    key,
    userName,
    entry.lesson || "",
    entry.hanja || "",
    entry.correctAnswer || "",
    entry.lastUserAnswer || "",
    Number(entry.wrongCount) || 1,
    Boolean(entry.resolved),
    new Date()
  ]);
}

function resolveWrong_(sheet, userName, key) {
  const last = sheet.getLastRow();
  if (last < 2) return;
  const rows = sheet.getRange(2, 1, last - 1, 9).getValues();
  for (let i = 0; i < rows.length; i++) {
    if (String(rows[i][0]) === String(key) && String(rows[i][1]) === userName) {
      sheet.getRange(i + 2, 8).setValue(true);
      return;
    }
  }
}

function upsertWord_(sheet, w) {
  const last = sheet.getLastRow();
  const id = String(w.id || ("custom-" + Date.now()));
  const meaningsStr = Array.isArray(w.meanings) ? w.meanings.join(", ") : String(w.meanings || "");
  if (last >= 2) {
    const ids = sheet.getRange(2, 1, last - 1, 1).getValues().flat().map(String);
    const idx = ids.indexOf(id);
    if (idx !== -1) {
      sheet.getRange(idx + 2, 2, 1, 6).setValues([[
        w.lesson || "추가 단원",
        w.hanja || "",
        meaningsStr,
        w.sound || "",
        w.tip || "",
        w.idiom || ""
      ]]);
      return;
    }
  }
  sheet.appendRow([
    id,
    w.lesson || "추가 단원",
    w.hanja || "",
    meaningsStr,
    w.sound || "",
    w.tip || "",
    w.idiom || ""
  ]);
}
