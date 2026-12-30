const http = require("http");
const fs = require("fs");
const path = require("path");
const AdmZip = require("adm-zip");

const PORT = Number(process.env.PORT || 7860);
const ROOT_DIR = __dirname;
const PUBLIC_DIR = path.join(ROOT_DIR, "public");
const DATA_DIR = path.join(ROOT_DIR, "data");

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const FILES = {
  exams: path.join(DATA_DIR, "exams.json"),
  submissions: path.join(DATA_DIR, "submissions.json"),
  classes: path.join(DATA_DIR, "classes.json"),
  activeSessions: path.join(DATA_DIR, "active_sessions.json"),
  settings: path.join(DATA_DIR, "settings.json")
};

for (const [k, p] of Object.entries(FILES)) {
  if (!fs.existsSync(p)) {
    const init = k === "settings" ? '{"geminiApiKey":"","aiAutoGradeOnSubmit":true}' : "[]";
    fs.writeFileSync(p, init, "utf8");
  }
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon"
};

function readJson(filePath, fallback = []) {
  try {
    const raw = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "").trim();
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(filePath, data) {
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf8");
  const filename = path.basename(filePath);
  if (SYNCED_FILES.includes(filename)) {
    scheduleGitHubPush(filename);
  }
}

// -------------------- GITHUB PERSISTENT STORAGE (branch: data) --------------------
const GITHUB_TOKEN = (process.env.GITHUB_TOKEN || "").trim();
const GITHUB_REPO = (process.env.GITHUB_REPO || "thanhyendk-wq/phong-thi").trim();
const GITHUB_DATA_BRANCH = (process.env.GITHUB_DATA_BRANCH || "data").trim();
const SYNCED_FILES = ["exams.json", "submissions.json", "classes.json", "settings.json"];
const ghShas = {};
const ghDebounceTimers = {};
const ghPushQueues = {};

function ghHeaders() {
  return {
    Authorization: `Bearer ${GITHUB_TOKEN}`,
    Accept: "application/vnd.github+json",
    "User-Agent": "PhongThiThongMinh-Sync",
    "Content-Type": "application/json"
  };
}

async function ensureDataBranchExists() {
  if (!GITHUB_TOKEN) return false;
  try {
    const refRes = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/git/ref/heads/${GITHUB_DATA_BRANCH}`, { headers: ghHeaders() });
    if (refRes.ok) return true;
    const mainRes = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/git/ref/heads/main`, { headers: ghHeaders() });
    if (!mainRes.ok) return false;
    const mainData = await mainRes.json();
    const createRes = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/git/refs`, {
      method: "POST",
      headers: ghHeaders(),
      body: JSON.stringify({ ref: `refs/heads/${GITHUB_DATA_BRANCH}`, sha: mainData.object.sha })
    });
    return createRes.ok;
  } catch {
    return false;
  }
}

async function syncFromGitHub() {
  if (!GITHUB_TOKEN) return;
  const ok = await ensureDataBranchExists();
  if (!ok) {
    console.warn("GitHub sync skipped: could not access repo/branch");
    return;
  }
  for (const filename of SYNCED_FILES) {
    try {
      const res = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/contents/${filename}?ref=${GITHUB_DATA_BRANCH}`, { headers: ghHeaders() });
      if (!res.ok) continue;
      const meta = await res.json();
      ghShas[filename] = meta.sha;
      let contentStr = "";
      if (meta.content) {
        contentStr = Buffer.from(meta.content.replace(/\n/g, ""), "base64").toString("utf8");
      } else if (meta.sha) {
        const blobRes = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/git/blobs/${meta.sha}`, { headers: ghHeaders() });
        if (blobRes.ok) {
          const blob = await blobRes.json();
          contentStr = Buffer.from((blob.content || "").replace(/\n/g, ""), "base64").toString("utf8");
        }
      }
      if (contentStr.trim()) {
        fs.writeFileSync(path.join(DATA_DIR, filename), contentStr, "utf8");
        console.log(`Synced ${filename} from GitHub (${GITHUB_DATA_BRANCH})`);
      }
    } catch (e) {
      console.warn(`GitHub pull error (${filename}):`, e.message);
    }
  }
}

async function pushFileToGitHub(filename) {
  if (!GITHUB_TOKEN) return;
  const filePath = path.join(DATA_DIR, filename);
  if (!fs.existsSync(filePath)) return;
  const contentB64 = fs.readFileSync(filePath).toString("base64");
  const url = `https://api.github.com/repos/${GITHUB_REPO}/contents/${filename}`;

  for (let attempt = 0; attempt < 2; attempt++) {
    if (!ghShas[filename]) {
      try {
        const getRes = await fetch(`${url}?ref=${GITHUB_DATA_BRANCH}`, { headers: ghHeaders() });
        if (getRes.ok) {
          const meta = await getRes.json();
          ghShas[filename] = meta.sha;
        }
      } catch {}
    }
    const body = {
      message: `Auto-sync ${filename}`,
      content: contentB64,
      branch: GITHUB_DATA_BRANCH
    };
    if (ghShas[filename]) body.sha = ghShas[filename];
    const putRes = await fetch(url, {
      method: "PUT",
      headers: ghHeaders(),
      body: JSON.stringify(body)
    });
    if (putRes.ok) {
      const data = await putRes.json();
      ghShas[filename] = data.content?.sha;
      return;
    }
    if (putRes.status === 409 || putRes.status === 422) {
      ghShas[filename] = null;
      continue;
    }
    const errText = await putRes.text();
    console.warn(`GitHub push failed (${filename}):`, putRes.status, errText.slice(0, 200));
    return;
  }
}

function scheduleGitHubPush(filename) {
  if (!GITHUB_TOKEN) return;
  clearTimeout(ghDebounceTimers[filename]);
  ghDebounceTimers[filename] = setTimeout(() => {
    const prev = ghPushQueues[filename] || Promise.resolve();
    ghPushQueues[filename] = prev.then(() => pushFileToGitHub(filename)).catch(() => {});
  }, 1500);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", c => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function sendJson(res, status, obj) {
  const buf = Buffer.from(JSON.stringify(obj), "utf8");
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Content-Length": buf.length
  });
  res.end(buf);
}

// -------------------- WORD / EXCEL PARSER --------------------
function decodeXml(s) {
  return String(s || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function parseDocxBuffer(buf) {
  const zip = new AdmZip(buf);
  const entry = zip.getEntry("word/document.xml");
  if (!entry) throw new Error("File Word không hợp lệ.");
  const xml = entry.getData().toString("utf8");

  const lines = [];
  const bodyMatch = xml.match(/<w:body>([\s\S]*?)<\/w:body>/);
  const bodyXml = bodyMatch ? bodyMatch[1] : xml;

  const blockRegex = /(<w:p[\s>][\s\S]*?<\/w:p>|<w:tbl[\s>][\s\S]*?<\/w:tbl>)/g;
  let m;
  while ((m = blockRegex.exec(bodyXml)) !== null) {
    const block = m[1];
    if (block.startsWith("<w:p")) {
      const tMatches = [...block.matchAll(/<w:t[^>]*>([\s\S]*?)<\/w:t>/g)];
      const text = decodeXml(tMatches.map(x => x[1]).join("")).trim();
      if (text && !/^[_\-.\s]{5,}$/.test(text)) {
        const hasNumPr = /<w:numPr[\s>]/.test(block);
        const underlined = /<w:u\b/.test(block) && !/<w:u\s+w:val="none"/.test(block);
        lines.push({ kind: "p", text, hasNumPr, underlined });
      }
    } else if (block.startsWith("<w:tbl")) {
      const rows = [...block.matchAll(/<w:tr[\s>][\s\S]*?<\/w:tr>/g)];
      const rowTexts = [];
      for (const r of rows) {
        const cells = [...r[0].matchAll(/<w:tc[\s>][\s\S]*?<\/w:tc>/g)].map(tc => {
          const ts = [...tc[0].matchAll(/<w:t[^>]*>([\s\S]*?)<\/w:t>/g)].map(x => decodeXml(x[1]));
          return ts.join(" ").replace(/\s{2,}/g, " ").trim();
        }).filter(Boolean);
        if (cells.length) rowTexts.push(cells.join(" | "));
      }
      if (rowTexts.length) {
        lines.push({ kind: "tbl", text: rowTexts.join("\n"), hasNumPr: false, underlined: false });
      }
    }
  }

  return parseExamLines(lines);
}

function parseExamLines(lines) {
  const questions = [];
  let currentSection = "mcq";
  let currentGroup = "";
  let currentQ = null;
  const answerKeyMap = {};

  for (const item of lines) {
    const line = item.text;

    if (item.kind === "tbl") {
      if (currentQ) { questions.push(currentQ); currentQ = null; }
      const boxText = "📦 " + line;
      currentGroup = currentGroup ? `${currentGroup}\n${boxText}` : boxText;
      continue;
    }

    if (/(TỰ LUẬN|TU LUAN|ESSAY|WRITING|PHẦN\s*II|PART\s*B)/i.test(line)) {
      if (currentQ) { questions.push(currentQ); currentQ = null; }
      currentSection = "essay";
      currentGroup = line;
      continue;
    }
    if (/(TRẮC NGHIỆM|TRAC NGHIEM|MULTIPLE CHOICE|PHẦN\s*I|PART\s*A)/i.test(line)) {
      if (currentQ) { questions.push(currentQ); currentQ = null; }
      currentSection = "mcq";
      currentGroup = line;
      continue;
    }

    if (/^(Complete|Combine|Rewrite|Choose|Fill|Read|Use|Put|Give|Find|Change|Make|Correct|Identify|Supply|Match|Answer|There is at least one mistake|Viết|Hoàn thành|Chọn|Điền|Tìm|Đọc)(?:\s+|the\b)/i.test(line)) {
      if (currentQ) { questions.push(currentQ); currentQ = null; }
      currentGroup = line;
      continue;
    }

    if (/^(ĐÁP ÁN|DAP AN|KEY)\b/i.test(line) || /(\d+\s*[.\-:]\s*[A-D]\s*){2,}/.test(line)) {
      for (const km of line.matchAll(/(\d+)\s*[.\-:\s]\s*([A-Da-d])/g)) {
        const idx = "ABCD".indexOf(km[2].toUpperCase());
        if (idx >= 0) answerKeyMap[Number(km[1])] = idx;
      }
      continue;
    }

    const explicitM = line.match(/^(?:Câu|Cau|Question|Bai|Bài)\s*(\d+)\s*[.:)]\s*(.*)$/i) || line.match(/^(\d+)\s*[.)]\s+(.+)$/);
    if (explicitM || (item.hasNumPr && !/^(\*?[A-D]\*?)\s*[.)]/i.test(line))) {
      if (currentQ) questions.push(currentQ);
      const qNum = explicitM ? Number(explicitM[1]) : questions.length + 1;
      const rawText = explicitM ? (explicitM[2].trim() || line) : line;
      currentQ = {
        id: "q-" + (questions.length + 1),
        num: qNum,
        type: currentSection,
        points: 1,
        group: currentGroup,
        text: rawText,
        options: [],
        correctIndex: 0,
        rubric: ""
      };
      continue;
    }

    if (currentQ && /^(\*?[A-D]\*?)\s*[.)]\s*/i.test(line)) {
      const optMatches = [...line.matchAll(/(?:^|\s|(?<=[a-z0-9]))(\*?[A-D]\*?)\s*[.)]\s*(.+?)(?=(?:\s+\*?[A-D]\*?\s*[.)]\s+|(?<=[a-z0-9])\*?[B-D]\*?\s*[.)]\s+)|$)/gi)];
      for (const om of optMatches) {
        const marker = om[1].toUpperCase();
        const optIdx = currentQ.options.length;
        if (marker.includes("*")) currentQ.correctIndex = optIdx;
        if (item.underlined && optMatches.length === 1) currentQ.correctIndex = optIdx;
        currentQ.options.push(om[2].trim());
      }
      currentQ.type = "mcq";
      continue;
    }

    if (currentQ && currentQ.options.length === 0) {
      currentQ.text = `${currentQ.text}\n${line}`.trim();
    }
  }
  if (currentQ) questions.push(currentQ);

  return questions.map(q => {
    if (q.options.length >= 2) {
      q.type = "mcq";
      while (q.options.length < 4) q.options.push("");
      q.options = q.options.slice(0, 4);
      if (answerKeyMap[q.num] !== undefined) q.correctIndex = answerKeyMap[q.num];
    } else {
      q.type = "essay";
      delete q.options;
      delete q.correctIndex;
    }
    delete q.num;
    return q;
  });
}

// -------------------- AI GRADING (ESSAY + SPEAKING AUDIO) --------------------
async function invokeAiGrading(exam, sub, apiKey) {
  const essayQuestions = (exam.questions || []).filter(q => q.type === "essay" || q.type === "speaking");
  if (essayQuestions.length === 0) return sub;

  const grades = {};
  let overallFeedback = "";
  let usedGemini = false;

  if (apiKey) {
    try {
      const parts = [];
      const items = essayQuestions.map((q, idx) => {
        const audioDataUrl = q.type === "speaking" ? (sub.audioAnswers?.[q.id] || "") : "";
        if (audioDataUrl && audioDataUrl.includes("base64,")) {
          const [meta, b64] = audioDataUrl.split("base64,");
          const mimeMatch = meta.match(/data:([^;]+)/);
          const mimeType = mimeMatch ? mimeMatch[1] : "audio/webm";
          parts.push({ text: `File ghi âm cho câu hỏi Nói có id="${q.id}":` });
          parts.push({ inlineData: { mimeType, data: b64 } });
        }
        return {
          id: q.id,
          type: q.type,
          group: q.group || "",
          question: q.text || "",
          rubric: q.rubric || "",
          maxPoints: Number(q.points || 0),
          studentAnswer: q.type === "speaking" ? (audioDataUrl ? "[Xem file ghi âm đính kèm]" : "") : String(sub.answers?.[q.id] || "")
        };
      });

      const promptText = `Bạn là giáo viên chấm bài tự luận / IELTS Writing & Speaking chuyên nghiệp. Hãy chấm điểm từng câu trả lời (văn bản hoặc file ghi âm nói) của học sinh dưới đây, đồng thời chỉ ra các lỗi sai cụ thể (ngữ pháp, từ vựng, phát âm/diễn đạt) và gợi ý cách sửa.
Quy tắc:
- Điểm mỗi câu phải nằm trong khoảng [0, maxPoints].
- Nếu học sinh bỏ trống hoặc không ghi âm, cho 0 điểm.
- Với câu type="speaking", hãy nghe kỹ file ghi âm đính kèm, nhận xét về phát âm, độ trôi chảy, từ vựng, ngữ pháp bằng tiếng Việt trong "comment".
- Với câu type="essay", trong mảng "corrections", trường "wrong" PHẢI là cụm từ trích chính xác nguyên văn từ studentAnswer.
- Trả về ĐÚNG định dạng JSON:
{
  "grades": {
    "<id_cau_hoi>": {
      "score": <số>,
      "comment": "<nhận xét chi tiết và gợi ý cải thiện bằng tiếng Việt>",
      "corrections": [
        { "wrong": "<cụm từ sai nguyên văn>", "fix": "<gợi ý sửa>", "reason": "<giải thích ngắn gọn bằng tiếng Việt>" }
      ]
    }
  },
  "overallFeedback": "<nhận xét tổng quan ngắn gọn bằng tiếng Việt>"
}

Dữ liệu bài làm:
${JSON.stringify(items)}`;

      parts.unshift({ text: promptText });

      const models = ["gemini-flash-latest", "gemini-flash-lite-latest", "gemini-2.5-flash"];
      for (const mdl of models) {
        try {
          const resp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${mdl}:generateContent?key=${apiKey}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              contents: [{ parts }],
              generationConfig: { responseMimeType: "application/json", temperature: 0.2, thinkingConfig: { thinkingBudget: 0 } }
            })
          });
          if (!resp.ok) continue;
          const data = await resp.json();
          const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
          if (!rawText) continue;
          const parsed = JSON.parse(rawText);
          for (const q of essayQuestions) {
            const g = parsed.grades?.[q.id];
            const maxPts = Number(q.points || 0);
            const sc = g && g.score !== undefined ? Math.min(maxPts, Math.max(0, Number(g.score))) : 0;
            grades[q.id] = {
              score: Math.round(sc * 100) / 100,
              comment: String(g?.comment || ""),
              corrections: Array.isArray(g?.corrections) ? g.corrections : []
            };
          }
          overallFeedback = parsed.overallFeedback ? `[Gemini AI] ${parsed.overallFeedback}` : "[Gemini AI] Đã chấm tự động.";
          usedGemini = true;
          break;
        } catch {}
      }
    } catch {}
  }

  if (!usedGemini) {
    let answered = 0;
    for (const q of essayQuestions) {
      const maxPts = Number(q.points || 0);
      if (q.type === "speaking") {
        const hasAudio = Boolean(sub.audioAnswers?.[q.id]);
        if (!hasAudio) {
          grades[q.id] = { score: 0, comment: "Chưa ghi âm.", corrections: [] };
        } else {
          answered++;
          grades[q.id] = { score: Math.round(maxPts * 0.7 * 100) / 100, comment: "Đã ghi âm bài nói (Chấm sơ bộ cục bộ — cấu hình Gemini Key để AI nghe và chấm phát âm).", corrections: [] };
        }
        continue;
      }
      const ans = String(sub.answers?.[q.id] || "").trim();
      if (!ans) {
        grades[q.id] = { score: 0, comment: "Bỏ trống.", corrections: [] };
      } else {
        answered++;
        const wc = ans.split(/\s+/).length;
        const ratio = wc >= 15 ? 0.8 : wc >= 5 ? 0.65 : 0.5;
        grades[q.id] = {
          score: Math.round(maxPts * ratio * 100) / 100,
          comment: `Đã trả lời (${wc} từ) - Chấm sơ bộ cục bộ.`,
          corrections: []
        };
      }
    }
    overallFeedback = `[Chấm tự động cục bộ] Đã làm ${answered}/${essayQuestions.length} câu.`;
  }

  let essayTotal = 0;
  const essayGrades = {};
  const aiComments = {};
  const aiCorrections = {};
  for (const [k, v] of Object.entries(grades)) {
    essayTotal += v.score;
    essayGrades[k] = v.score;
    aiComments[k] = v.comment;
    aiCorrections[k] = v.corrections;
  }

  return {
    ...sub,
    essayGrades,
    aiComments,
    aiCorrections,
    essayScore: Math.round(essayTotal * 100) / 100,
    totalScore: Math.round((Number(sub.mcqScore || 0) + essayTotal) * 100) / 100,
    teacherFeedback: overallFeedback,
    aiGraded: true,
    aiEngine: usedGemini ? "gemini" : "local"
  };
}

// -------------------- HTTP SERVER --------------------
const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    const pathname = urlObj.pathname;
    const method = req.method;

    if (method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type"
      });
      return res.end();
    }

    if (pathname === "/api/public-url" && method === "GET") {
      return sendJson(res, 200, { url: "" });
    }

    if (pathname === "/api/exam-ping" && method === "GET") {
      const id = urlObj.searchParams.get("id");
      const ex = readJson(FILES.exams).find(x => x.id === id);
      if (!ex) return sendJson(res, 404, { error: "not found" });
      return sendJson(res, 200, { durationMinutes: Number(ex.durationMinutes || 15), extraMinutes: Number(ex.extraMinutes || 0) });
    }

    if (pathname === "/api/exams") {
      if (method === "GET") return sendJson(res, 200, readJson(FILES.exams));
      if (method === "POST") {
        const exam = JSON.parse(await readBody(req));
        const list = readJson(FILES.exams);
        const idx = list.findIndex(x => x.id === exam.id);
        if (idx >= 0) list[idx] = exam; else list.push(exam);
        writeJson(FILES.exams, list);
        return sendJson(res, 200, exam);
      }
      if (method === "DELETE") {
        const id = urlObj.searchParams.get("id");
        writeJson(FILES.exams, readJson(FILES.exams).filter(x => x.id !== id));
        return sendJson(res, 200, { ok: true });
      }
    }

    if (pathname === "/api/submissions") {
      if (method === "GET") return sendJson(res, 200, readJson(FILES.submissions));
      if (method === "POST") {
        const sub = JSON.parse(await readBody(req));
        const list = readJson(FILES.submissions);
        const idx = list.findIndex(x => x.id === sub.id);
        if (idx >= 0) list[idx] = sub; else list.push(sub);
        writeJson(FILES.submissions, list);
        return sendJson(res, 200, sub);
      }
      if (method === "DELETE") {
        const id = urlObj.searchParams.get("id");
        writeJson(FILES.submissions, id === "all" ? [] : readJson(FILES.submissions).filter(x => x.id !== id));
        return sendJson(res, 200, { ok: true });
      }
    }

    if (pathname === "/api/classes") {
      if (method === "GET") return sendJson(res, 200, readJson(FILES.classes));
      if (method === "POST") {
        const cls = JSON.parse(await readBody(req));
        const list = readJson(FILES.classes);
        const idx = list.findIndex(x => x.id === cls.id);
        if (idx >= 0) list[idx] = cls; else list.push(cls);
        writeJson(FILES.classes, list);
        return sendJson(res, 200, cls);
      }
      if (method === "DELETE") {
        const id = urlObj.searchParams.get("id");
        writeJson(FILES.classes, readJson(FILES.classes).filter(x => x.id !== id));
        return sendJson(res, 200, { ok: true });
      }
    }

    if (pathname === "/api/active-sessions" && method === "GET") {
      return sendJson(res, 200, readJson(FILES.activeSessions));
    }

    if (pathname === "/api/heartbeat" && method === "POST") {
      const hb = JSON.parse(await readBody(req));
      const list = readJson(FILES.activeSessions);
      const idx = list.findIndex(x => x.examId === hb.examId && x.studentId === hb.studentId);
      if (idx >= 0) list[idx] = hb; else list.push(hb);
      writeJson(FILES.activeSessions, list);
      return sendJson(res, 200, { ok: true });
    }

    if (pathname === "/api/settings") {
      if (method === "GET") {
        const cur = readJson(FILES.settings, { geminiApiKey: "", aiAutoGradeOnSubmit: true });
        const hasGeminiKey = Boolean(cur.geminiApiKey || process.env.GEMINI_API_KEY);
        return sendJson(res, 200, { hasGeminiKey, aiAutoGradeOnSubmit: Boolean(cur.aiAutoGradeOnSubmit) });
      }
      if (method === "POST") {
        const inp = JSON.parse(await readBody(req));
        const cur = readJson(FILES.settings, { geminiApiKey: "", aiAutoGradeOnSubmit: true });
        if (inp.geminiApiKey !== undefined && inp.geminiApiKey !== "__KEEP__") cur.geminiApiKey = String(inp.geminiApiKey).trim();
        if (inp.aiAutoGradeOnSubmit !== undefined) cur.aiAutoGradeOnSubmit = Boolean(inp.aiAutoGradeOnSubmit);
        writeJson(FILES.settings, cur);
        return sendJson(res, 200, { ok: true, hasGeminiKey: Boolean(cur.geminiApiKey || process.env.GEMINI_API_KEY), aiAutoGradeOnSubmit: cur.aiAutoGradeOnSubmit });
      }
    }

    if (pathname === "/api/ai-grade" && method === "POST") {
      const { submissionId } = JSON.parse(await readBody(req));
      const subs = readJson(FILES.submissions);
      const idx = subs.findIndex(s => s.id === submissionId);
      if (idx < 0) return sendJson(res, 404, { error: "Không tìm thấy bài nộp" });
      const exam = readJson(FILES.exams).find(e => e.id === subs[idx].examId);
      if (!exam) return sendJson(res, 404, { error: "Không tìm thấy đề thi" });
      const set = readJson(FILES.settings, {});
      const apiKey = set.geminiApiKey || process.env.GEMINI_API_KEY || "";
      const graded = await invokeAiGrading(exam, subs[idx], apiKey);
      subs[idx] = graded;
      writeJson(FILES.submissions, subs);
      return sendJson(res, 200, graded);
    }

    if (pathname === "/api/parse-exam" && method === "POST") {
      const { filename, contentBase64 } = JSON.parse(await readBody(req));
      const buf = Buffer.from(contentBase64, "base64");
      const ext = path.extname(filename || "").toLowerCase();
      if (ext !== ".docx") return sendJson(res, 400, { error: "Bản Cloud hỗ trợ tải file .docx (Word)." });
      return sendJson(res, 200, { filename, questions: parseDocxBuffer(buf) });
    }

    // Static files
    const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    const filePath = path.join(PUBLIC_DIR, rel);
    if (filePath.startsWith(PUBLIC_DIR) && fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      const ext = path.extname(filePath).toLowerCase();
      const data = fs.readFileSync(filePath);
      res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream", "Content-Length": method === "HEAD" ? 0 : data.length });
      return res.end(method === "HEAD" ? undefined : data);
    }

    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("404 Not Found");
  } catch (err) {
    sendJson(res, 500, { error: err.message });
  }
});

syncFromGitHub().finally(() => {
  server.listen(PORT, "0.0.0.0", () => {
    console.log(`Phong Thi Thong Minh running on port ${PORT} (GitHub sync: ${GITHUB_TOKEN ? "ON" : "OFF"})`);
  });
});
