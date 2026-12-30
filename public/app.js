// ============================================================
// OLM-Style Online Exam App - Core Frontend & Anti-Cheat Logic
// ============================================================

const TEACHER_PIN = "123456";
const DRAFT_KEY = "olm_active_exam_draft";

let exams = [];
let submissions = [];
let classes = [];
let activeSessions = [];

// Active Exam Session State
let session = null; // { exam, classId, studentId, studentName, studentClass, answers, essayImages, startedAt, remainingSec, timerId, violations, submitted, antiCheatArmed }
let editingExamId = null;
let editingClassId = null;
let assigningExamId = null;
let editorQuestions = [];
let gradingSubId = null;
const urlParams = new URLSearchParams(window.location.search);
const urlExamParam = urlParams.get("exam");
const urlClassParam = urlParams.get("class");
const urlSubParam = urlParams.get("sub");
let isFreeMode = urlParams.get("mode") === "free";
let assignBaseOrigin = window.location.origin;

const TEACHER_DEVICE_KEY = "olm_is_teacher_device";
if (urlParams.get("gv") === "1") {
  try { localStorage.setItem(TEACHER_DEVICE_KEY, "1"); } catch (e) {}
}

function isTeacherDevice() {
  const host = window.location.hostname;
  const isLocal = host === "localhost" || host === "127.0.0.1";
  let saved = false;
  try { saved = localStorage.getItem(TEACHER_DEVICE_KEY) === "1"; } catch (e) {}
  // If opened via student exam link (?exam=...), force student-only view unless ?gv=1 is explicitly passed
  if (urlExamParam && urlParams.get("gv") !== "1") {
    return false;
  }
  return isLocal || saved || urlParams.get("gv") === "1";
}

function applyRoleVisibility() {
  const showTeacher = isTeacherDevice();
  document.getElementById("btnNavStudent")?.classList.toggle("hidden", !showTeacher);
  document.getElementById("btnNavTeacher")?.classList.toggle("hidden", !showTeacher);
}

// -------------------- INIT --------------------
document.addEventListener("DOMContentLoaded", async () => {
  applyRoleVisibility();
  await loadData();
  if (urlSubParam) {
    const targetSub = submissions.find(s => s.id === urlSubParam);
    const targetExam = targetSub ? exams.find(e => e.id === targetSub.examId) : null;
    if (targetSub && (targetSub.releasedToStudent || targetExam?.allowReviewPaper)) {
      renderResultView(targetSub);
      showView("result");
      return;
    }
  }
  applyStudentEntryModeUI();
  renderStudentClassSelect();
  setupAntiCheatListeners();
  if (urlParams.get("gv") === "1") {
    openTeacherAuth();
  }
});

async function loadData() {
  try {
    const [exRes, subRes, clsRes] = await Promise.all([
      fetch("/api/exams"),
      fetch("/api/submissions"),
      fetch("/api/classes")
    ]);
    exams = await exRes.json();
    submissions = await subRes.json();
    classes = await clsRes.json();
    if (!Array.isArray(exams)) exams = [];
    if (!Array.isArray(submissions)) submissions = [];
    if (!Array.isArray(classes)) classes = [];
  } catch (err) {
    console.error("Không thể tải dữ liệu từ server:", err);
  }
}

// -------------------- NAVIGATION --------------------
function showView(viewId) {
  const views = ["view-student-home", "view-exam-room", "view-result", "view-teacher"];
  views.forEach(v => document.getElementById(v).classList.add("hidden"));
  document.getElementById("view-" + viewId).classList.remove("hidden");

  // Hide main navbar during exam room
  const navbar = document.getElementById("navbar");
  if (viewId === "exam-room") {
    navbar.classList.add("hidden");
  } else {
    navbar.classList.remove("hidden");
  }
}

function goHome() {
  if (session && !session.submitted) return;
  showView("student-home");
  loadData().then(renderStudentClassSelect);
}

function openModal(id) {
  document.getElementById(id).classList.remove("hidden");
}

function closeModal(id) {
  document.getElementById(id).classList.add("hidden");
}

// -------------------- STUDENT HOME --------------------
function toggleStudentEntryMode() {
  isFreeMode = !isFreeMode;
  applyStudentEntryModeUI();
  if (isFreeMode) {
    renderFreeModeExamSelect();
  } else {
    onStudentClassChange();
  }
}

function applyStudentEntryModeUI() {
  const rosterBox = document.getElementById("rosterModeFields");
  const freeBox = document.getElementById("freeModeFields");
  const toggleBtn = document.getElementById("btnToggleFreeMode");
  if (!rosterBox || !freeBox || !toggleBtn) return;

  rosterBox.classList.toggle("hidden", isFreeMode);
  freeBox.classList.toggle("hidden", !isFreeMode);
  // Hide mode switch when opened via a dedicated class or free link
  if (urlClassParam || urlParams.get("mode") === "free") {
    toggleBtn.classList.add("hidden");
  } else {
    toggleBtn.classList.remove("hidden");
    toggleBtn.textContent = isFreeMode ? "Chọn theo danh sách lớp" : "Thi tự do (tự nhập tên)";
  }
}

function renderFreeModeExamSelect() {
  const examSel = document.getElementById("examSelect");
  let openExams = exams.filter(e => e.isOpen);
  if (urlExamParam) {
    openExams = openExams.filter(e => e.id === urlExamParam);
  }
  examSel.innerHTML = openExams.length === 0
    ? `<option value="">-- Hiện chưa có đề thi nào đang mở --</option>`
    : (openExams.length === 1 ? "" : `<option value="">-- Chọn bài kiểm tra --</option>`) +
      openExams.map(e => `<option value="${e.id}">${escapeHtml(e.title)} (${e.durationMinutes} phút)</option>`).join("");

  if (urlExamParam && openExams.some(e => e.id === urlExamParam)) {
    examSel.value = urlExamParam;
  }
  onStudentExamChange();
}

function renderStudentClassSelect() {
  const clsSel = document.getElementById("stuClassSelect");
  let visibleClasses = classes;
  if (!isFreeMode && urlClassParam) {
    visibleClasses = classes.filter(c => c.id === urlClassParam);
  }

  if (visibleClasses.length === 0) {
    clsSel.innerHTML = `<option value="">-- Chưa có lớp học nào --</option>`;
  } else if (visibleClasses.length === 1 && urlClassParam) {
    const c = visibleClasses[0];
    clsSel.innerHTML = `<option value="${c.id}">Lớp ${escapeHtml(c.name)} (${(c.students || []).length} HS)</option>`;
    clsSel.value = c.id;
  } else {
    clsSel.innerHTML = `<option value="">-- Chọn lớp của em --</option>` +
      visibleClasses.map(c => `<option value="${c.id}">Lớp ${escapeHtml(c.name)} (${(c.students || []).length} HS)</option>`).join("");
  }
  if (isFreeMode) {
    renderFreeModeExamSelect();
  } else {
    onStudentClassChange();
  }
}

function onStudentClassChange() {
  const classId = document.getElementById("stuClassSelect").value;
  const nameSel = document.getElementById("stuNameSelect");
  const examSel = document.getElementById("examSelect");

  const cls = classes.find(c => c.id === classId);
  if (!cls) {
    nameSel.innerHTML = `<option value="">-- Vui lòng chọn lớp trước --</option>`;
    examSel.innerHTML = `<option value="">-- Vui lòng chọn lớp trước --</option>`;
    document.getElementById("examPreviewMeta").classList.add("hidden");
    checkStudentExamLock();
    return;
  }

  const students = cls.students || [];
  nameSel.innerHTML = students.length === 0
    ? `<option value="">-- Lớp chưa có danh sách học sinh --</option>`
    : `<option value="">-- Chọn đúng tên của em --</option>` +
      students.map(s => `<option value="${s.id}">${escapeHtml(s.name)}</option>`).join("");

  let openExams = exams.filter(e => {
    if (!e.isOpen) return false;
    // If opened via a direct ?exam=... link, allow it unless explicitly disabled for this class
    if (urlExamParam && e.id === urlExamParam) {
      const explicitDisabled = e.classSchedules?.[classId]?.enabled === false;
      return !explicitDisabled;
    }
    return !e.assignedClassIds || e.assignedClassIds.length === 0 || e.assignedClassIds.includes(classId);
  });
  if (urlExamParam) {
    openExams = openExams.filter(e => e.id === urlExamParam);
  }

  examSel.innerHTML = openExams.length === 0
    ? `<option value="">-- Chưa có bài kiểm tra nào giao cho lớp ${escapeHtml(cls.name)} --</option>`
    : (openExams.length === 1 && urlExamParam ? "" : `<option value="">-- Chọn bài kiểm tra --</option>`) +
      openExams.map(e => `<option value="${e.id}">${escapeHtml(e.title)} (${e.durationMinutes} phút)</option>`).join("");

  if (urlExamParam && openExams.some(e => e.id === urlExamParam)) {
    examSel.value = urlExamParam;
  }

  onStudentExamChange();
}

function onStudentIdentityChange() {
  checkStudentExamLock();
}

function getEffectiveSchedule(exam) {
  const targetKey = isFreeMode ? "free" : (document.getElementById("stuClassSelect")?.value || "");
  const perTarget = targetKey && exam.classSchedules ? exam.classSchedules[targetKey] : null;
  if (perTarget) {
    return {
      startTime: perTarget.startTime || "",
      endTime: perTarget.endTime || "",
      enabled: perTarget.enabled !== false
    };
  }
  return {
    startTime: exam.startTime || "",
    endTime: exam.endTime || "",
    enabled: true
  };
}

function onStudentExamChange() {
  const examId = document.getElementById("examSelect").value;
  const exam = exams.find(x => x.id === examId);
  const metaBox = document.getElementById("examPreviewMeta");
  if (!exam) {
    metaBox.classList.add("hidden");
  } else {
    const mcqCount = exam.questions.filter(q => q.type === "mcq").length;
    const essayCount = exam.questions.filter(q => q.type === "essay").length;
    const totalPts = Math.round(exam.questions.reduce((s, q) => s + Number(q.points || 0), 0) * 100) / 100;
    const sched = getEffectiveSchedule(exam);
    const timeWindow = (sched.startTime || sched.endTime)
      ? `<div><strong>Lịch thi:</strong> ${sched.startTime ? "Từ " + formatDateTime(sched.startTime) : "Mở ngay"} ${sched.endTime ? "→ Đến " + formatDateTime(sched.endTime) : ""}</div>`
      : "";
    const maxAtt = Number(exam.maxAttempts ?? 1);
    const attText = maxAtt === 0 ? "Không giới hạn lượt" : (maxAtt === 1 ? "1 lần (không làm lại)" : `Tối đa ${maxAtt} lần`);
    metaBox.innerHTML = `
      <div><strong>Môn:</strong> ${escapeHtml(exam.subject)} | <strong>Mã đề:</strong> ${escapeHtml(exam.code)}</div>
      <div><strong>Cấu trúc:</strong> ${mcqCount} Trắc nghiệm + ${essayCount} Tự luận (Tổng ${totalPts} điểm)</div>
      <div><strong>Thời gian làm bài:</strong> ${exam.durationMinutes} phút (${exam.autoSubmitOnTimeout !== false ? "Hết giờ tự thu bài" : "Không tự thu"}) | <strong>Số lượt:</strong> ${attText}</div>
      ${timeWindow}
    `;
    metaBox.classList.remove("hidden");
  }
  checkStudentExamLock();
}

function checkStudentExamLock() {
  const classId = document.getElementById("stuClassSelect").value;
  const studentId = document.getElementById("stuNameSelect").value;
  const examId = document.getElementById("examSelect").value;
  const notice = document.getElementById("studentLockNotice");
  const btn = document.getElementById("btnStartExam");

  const exam = exams.find(x => x.id === examId);
  if (exam) {
    const sched = getEffectiveSchedule(exam);
    if (!sched.enabled) {
      notice.style.background = "#fef2f2";
      notice.style.borderColor = "#fecaca";
      notice.style.color = "#991b1b";
      notice.innerHTML = `🔒 <strong>Đề thi hiện đang tạm khóa cho đối tượng này.</strong>`;
      notice.classList.remove("hidden");
      btn.disabled = true;
      return true;
    }
    const now = Date.now();
    if (sched.startTime && now < new Date(sched.startTime).getTime()) {
      notice.style.background = "#fef2f2";
      notice.style.borderColor = "#fecaca";
      notice.style.color = "#991b1b";
      notice.innerHTML = `🕒 <strong>Chưa đến giờ mở đề!</strong><br/>Đề thi sẽ mở lúc: <strong>${formatDateTime(sched.startTime)}</strong>.`;
      notice.classList.remove("hidden");
      btn.disabled = true;
      return true;
    }
    if (sched.endTime && now > new Date(sched.endTime).getTime()) {
      notice.style.background = "#fef2f2";
      notice.style.borderColor = "#fecaca";
      notice.style.color = "#991b1b";
      notice.innerHTML = `🔒 <strong>Đã hết thời gian mở đề!</strong><br/>Đề thi đã đóng lúc: <strong>${formatDateTime(sched.endTime)}</strong>.`;
      notice.classList.remove("hidden");
      btn.disabled = true;
      return true;
    }
  }

  if (!studentId || !examId || !exam) {
    notice.classList.add("hidden");
    btn.disabled = false;
    return false;
  }

  // Check attempts against exam.maxAttempts (default 1)
  const usedAttempts = submissions.filter(s =>
    s.examId === examId && s.studentId === studentId && !s.allowRetake
  ).length;
  const maxAtt = Number(exam.maxAttempts ?? 1);

  if (maxAtt > 0 && usedAttempts >= maxAtt) {
    const latestSub = submissions.filter(s => s.examId === examId && s.studentId === studentId).slice(-1)[0];
    const canViewReturned = Boolean(latestSub && (exam.allowReviewPaper || latestSub.releasedToStudent));
    notice.style.background = canViewReturned ? "#f0fdf4" : "#fef2f2";
    notice.style.borderColor = canViewReturned ? "#86efac" : "#fecaca";
    notice.style.color = canViewReturned ? "#166534" : "#991b1b";
    notice.innerHTML = `⚠️ <strong>Em đã hoàn thành bài kiểm tra (${usedAttempts}/${maxAtt} lần).</strong>` +
      (canViewReturned
        ? `<div style="margin-top:0.6rem;"><button type="button" class="btn btn-primary btn-sm" onclick="viewReleasedSubmission('${latestSub.id}')">📄 Xem bài đã chấm &amp; Nhận xét của cô</button></div>`
        : `<br/>Nếu muốn làm lại, hãy liên hệ Giáo viên bấm nút <strong>"Cho làm lại"</strong>.`);
    notice.classList.remove("hidden");
    btn.disabled = true;
    return true;
  }

  if (usedAttempts > 0) {
    notice.style.background = "#f0fdf4";
    notice.style.borderColor = "#86efac";
    notice.style.color = "#166534";
    notice.innerHTML = `ℹ️ <strong>Đây là lần làm bài thứ ${usedAttempts + 1}${maxAtt > 0 ? ` / ${maxAtt}` : " (Không giới hạn)"}</strong> của em.`;
    notice.classList.remove("hidden");
    btn.disabled = false;
    return false;
  }

  notice.classList.add("hidden");
  btn.disabled = false;
  return false;
}

async function handleStudentStart(e) {
  e.preventDefault();
  if (checkStudentExamLock()) return;

  const examId = document.getElementById("examSelect").value;
  const exam = exams.find(x => x.id === examId);

  let classId, studentId, studentName, studentClass;
  if (isFreeMode) {
    studentName = document.getElementById("freeStuName").value.trim();
    studentClass = document.getElementById("freeStuClass").value.trim() || "Tự do";
    if (!studentName || !exam) {
      alert("Vui lòng nhập Họ tên và chọn Bài kiểm tra!");
      return;
    }
    classId = "free";
    studentId = "free-" + studentName.toLowerCase().replace(/\s+/g, "-");
  } else {
    classId = document.getElementById("stuClassSelect").value;
    studentId = document.getElementById("stuNameSelect").value;
    const cls = classes.find(c => c.id === classId);
    const student = cls?.students?.find(s => s.id === studentId);
    if (!cls || !student || !exam) {
      alert("Vui lòng chọn đầy đủ Lớp, Tên học sinh và Bài kiểm tra!");
      return;
    }
    studentName = student.name;
    studentClass = cls.name;
  }

  const isMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);

  // Request Fullscreen on desktop only (mobile browsers/Zalo exit fullscreen on scroll/keyboard)
  if (!isMobile && exam.antiCheat?.requireFullscreen && document.documentElement.requestFullscreen) {
    try {
      await Promise.race([
        document.documentElement.requestFullscreen().catch(() => {}),
        new Promise(resolve => setTimeout(resolve, 350))
      ]);
    } catch (err) {
      console.warn("Không thể bật toàn màn hình tự động:", err);
    }
  }

  startExamSession(exam, classId, studentId, studentName, studentClass);
}

function shuffleArray(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function startExamSession(exam, classId, studentId, studentName, studentClass) {
  // Build session questions (applying shuffleQuestions / shuffleOptions if enabled)
  let sessionQuestions = exam.questions.map(q => {
    if (q.type === "speaking") {
      const audioData = session.audioAnswers?.[q.id] || "";
      const promptHtml = q.richPromptHtml
        ? `<div class="question-rich-prompt">${q.richPromptHtml}</div>`
        : `<div class="question-text">${escapeHtml(q.text)}</div>`;
      return groupBanner + `
        <div class="question-card" id="qcard-${q.id}" style="border-left-color:#7c3aed;">
          <div class="question-header">
            <span class="question-num">${q.customLabel ? escapeHtml(q.customLabel) : `Câu ${idx + 1} (Nói / Ghi âm - ${q.points} điểm)`}</span>
            <span class="badge" style="background:#ede9fe; color:#6d28d9;">🎙️ Nói (Ghi âm)</span>
          </div>
          ${promptHtml}
          <div style="background:#f8fafc; border:1.5px dashed #a78bfa; border-radius:10px; padding:1rem; margin-top:0.6rem;">
            <div style="display:flex; gap:0.6rem; flex-wrap:wrap; align-items:center;">
              <button type="button" class="btn btn-primary btn-sm" id="btnRecStart-${q.id}" onclick="startSpeakingRecord('${q.id}')">🎙️ ${audioData ? "Ghi âm lại" : "Bắt đầu ghi âm"}</button>
              <button type="button" class="btn btn-danger btn-sm hidden" id="btnRecStop-${q.id}" onclick="stopSpeakingRecord('${q.id}')">⏹️ Dừng ghi âm</button>
              <span id="recStatus-${q.id}" class="muted" style="font-weight:600;">${audioData ? "✅ Đã có bản ghi âm (nghe lại bên dưới)" : "Chưa ghi âm"}</span>
            </div>
            ${audioData ? `<audio controls src="${audioData}" style="width:100%; margin-top:0.75rem;"></audio>` : ""}
          </div>
        </div>
      `;
    } else if (q.type === "mcq") {
      let mappedOpts = q.options.map((text, idx) => ({ text, origIndex: idx }));
      if (exam.shuffleOptions) {
        mappedOpts = shuffleArray(mappedOpts);
      }
      return { ...q, displayOptions: mappedOpts };
    }
    return { ...q };
  });

  if (exam.shuffleQuestions) {
    // Shuffle both the order of groups AND the questions within each group (never mixing across groups)
    const groupMap = new Map();
    sessionQuestions.forEach(q => {
      const key = q.group || `__single_${q.id}`;
      if (!groupMap.has(key)) groupMap.set(key, []);
      groupMap.get(key).push(q);
    });
    sessionQuestions = shuffleArray(Array.from(groupMap.values())).map(bucket => shuffleArray(bucket)).flat();
  }

  session = {
    id: "sub-" + Date.now() + "-" + Math.random().toString(36).slice(2, 6),
    exam,
    questions: sessionQuestions,
    classId,
    studentId,
    studentName,
    studentClass,
    answers: {},      // { [qId]: index (mcq) | string (essay) }
    essayImages: {},  // { [qId]: base64 }
    audioAnswers: {}, // { [qId]: base64 audio dataURL }
    startedAt: new Date().toISOString(),
    initialDurationMinutes: Number(exam.durationMinutes || 15),
    appliedExtraMinutes: Number(exam.extraMinutes || 0),
    remainingSec: (Number(exam.durationMinutes || 15) + Number(exam.extraMinutes || 0)) * 60,
    timerId: null,
    syncTimerId: null,
    violations: 0,
    submitted: false,
    antiCheatArmed: false
  };

  document.getElementById("examRoomTitle").textContent = exam.title;
  document.getElementById("examStudentInfo").textContent = `${studentName} - Lớp ${studentClass}`;
  document.getElementById("violationCounter").textContent = `Vi phạm: 0`;

  const maxW = Number(exam.antiCheat?.maxWarnings ?? 0);
  document.getElementById("antiCheatRuleText").innerHTML = maxW === 0
    ? `Chuyển tab, mất tiêu điểm cửa sổ, thoát toàn màn hình hoặc đóng trình duyệt sẽ <strong>tự động thu bài ngay lập tức</strong>.`
    : `Được phép tối đa <strong>${maxW}</strong> lần cảnh báo. Vi phạm lần ${maxW + 1} sẽ <strong>thu bài ngay lập tức</strong>.`;

  const examRoomEl = document.getElementById("view-exam-room");
  if (examRoomEl) {
    examRoomEl.style.opacity = "1";
    examRoomEl.classList.toggle("no-copy-mode", Boolean(exam.antiCheat?.disableCopyPaste));
  }
  renderExamQuestions();
  renderQuestionPalette();
  updateTimerDisplay();
  saveDraft();

  showView("exam-room");

  // Send initial heartbeat so teacher immediately sees student entered the exam
  sendExamHeartbeat();

  // Arm anti-cheat slightly after fullscreen transition settles (800ms)
  setTimeout(() => {
    if (session && !session.submitted) {
      session.antiCheatArmed = true;
    }
  }, 800);

  session.timerId = setInterval(() => {
    if (!session || session.submitted) return;
    session.remainingSec--;
    if (session.remainingSec <= 0) {
      session.remainingSec = 0;
      updateTimerDisplay();
      if (session.exam.autoSubmitOnTimeout !== false) {
        submitExam(true, "Hết thời gian làm bài");
      } else {
        clearInterval(session.timerId);
      }
      return;
    }
    updateTimerDisplay();
  }, 1000);

  // Poll every 45s for live extra time added by teacher (tiny 40-byte payload) + send student progress heartbeat
  session.syncTimerId = setInterval(async () => {
    if (!session || session.submitted || !navigator.onLine) return;
    sendExamHeartbeat();
    try {
      const ctrl = new AbortController();
      const tid = setTimeout(() => ctrl.abort(), 5000);
      const res = await fetch(`/api/exam-ping?id=${encodeURIComponent(session.exam.id)}`, { signal: ctrl.signal });
      clearTimeout(tid);
      if (!res.ok) return;
      const latest = await res.json();
      if (!latest || latest.error) return;
      const newExtra = Number(latest.extraMinutes || 0);
      const newDur = Number(latest.durationMinutes || session.initialDurationMinutes);
      const deltaMin = (newExtra - session.appliedExtraMinutes) + (newDur - session.initialDurationMinutes);
      if (deltaMin > 0) {
        session.appliedExtraMinutes = newExtra;
        session.initialDurationMinutes = newDur;
        session.remainingSec += deltaMin * 60;
        updateTimerDisplay();
        const toast = document.getElementById("liveExtraTimeToast");
        if (toast) {
          toast.textContent = `⏱️ Cô vừa cộng thêm +${deltaMin} phút!`;
          toast.classList.remove("hidden");
          setTimeout(() => toast.classList.add("hidden"), 6000);
        }
      }
    } catch (e) {}
  }, 45000);
}

function formatGroupHeaderCard(groupText) {
  if (!groupText) return "";
  const parts = groupText.split("\n📦 ");
  const title = escapeHtml(parts[0]);
  const box = parts[1] ? `<div class="word-box">📦 ${escapeHtml(parts[1])}</div>` : "";
  return `<div class="group-header-card"><div>📌 ${title}</div>${box}</div>`;
}

function renderExamQuestions() {
  const container = document.getElementById("questionsContainer");
  const letters = ["A", "B", "C", "D", "E", "F"];
  let lastGroup = null;
  let renderedTemplates = new Set();

  container.innerHTML = session.questions.map((q, idx) => {
    let groupBanner = "";
    if (q.group && q.group !== lastGroup) {
      groupBanner = formatGroupHeaderCard(q.group);
      lastGroup = q.group;
    } else if (!q.group) {
      lastGroup = null;
    }

    // If this group uses a custom form/notes template with inline {{qId}} blanks, render the whole sheet once
    if (q.groupTemplate) {
      if (renderedTemplates.has(q.group)) {
        return "";
      }
      renderedTemplates.add(q.group);
      const renderedHtml = q.groupTemplate.replace(/\{\{([^}]+)\}\}/g, (_, qId) => {
        const val = session.answers[qId] || "";
        const qIndex = session.questions.findIndex(item => item.id === qId) + 1;
        return `<span id="qcard-${qId}"><input type="text" class="inline-blank-input" placeholder="Câu ${qIndex}..." value="${escapeHtml(val)}" oninput="updateEssayAnswer('${qId}', this.value)" /></span>`;
      });
      return groupBanner + `<div class="form-sheet-card">${renderedHtml}</div>`;
    }

    if (q.type === "speaking") {
      const audioData = session.audioAnswers?.[q.id] || "";
      const promptHtml = q.richPromptHtml
        ? `<div class="question-rich-prompt">${q.richPromptHtml}</div>`
        : `<div class="question-text">${escapeHtml(q.text)}</div>`;
      return groupBanner + `
        <div class="question-card" id="qcard-${q.id}" style="border-left-color:#7c3aed;">
          <div class="question-header">
            <span class="question-num">${q.customLabel ? escapeHtml(q.customLabel) : `Câu ${idx + 1} (Nói / Ghi âm - ${q.points} điểm)`}</span>
            <span class="badge" style="background:#ede9fe; color:#6d28d9;">🎙️ Nói (Ghi âm)</span>
          </div>
          ${promptHtml}
          <div style="background:#f8fafc; border:1.5px dashed #a78bfa; border-radius:10px; padding:1rem; margin-top:0.6rem;">
            <div style="display:flex; gap:0.6rem; flex-wrap:wrap; align-items:center;">
              <button type="button" class="btn btn-primary btn-sm" id="btnRecStart-${q.id}" onclick="startSpeakingRecord('${q.id}')">🎙️ ${audioData ? "Ghi âm lại" : "Bắt đầu ghi âm"}</button>
              <button type="button" class="btn btn-danger btn-sm hidden" id="btnRecStop-${q.id}" onclick="stopSpeakingRecord('${q.id}')">⏹️ Dừng ghi âm</button>
              <span id="recStatus-${q.id}" class="muted" style="font-weight:600;">${audioData ? "✅ Đã có bản ghi âm (nghe lại bên dưới)" : "Chưa ghi âm"}</span>
            </div>
            ${audioData ? `<audio controls src="${audioData}" style="width:100%; margin-top:0.75rem;"></audio>` : ""}
          </div>
        </div>
      `;
    } else if (q.type === "mcq") {
      const selected = session.answers[q.id];
      return groupBanner + `
        <div class="question-card" id="qcard-${q.id}">
          <div class="question-header">
            <span class="question-num">Câu ${idx + 1} (Trắc nghiệm - ${q.points} điểm)</span>
            <span class="badge badge-blue">Trắc nghiệm</span>
          </div>
          <div class="question-text">${escapeHtml(q.text)}</div>
          <div class="options-list">
            ${q.displayOptions.map((opt, displayIdx) => `
              <div class="option-item ${selected === opt.origIndex ? "selected" : ""}" data-orig-index="${opt.origIndex}" onclick="selectMcqOption('${q.id}', ${opt.origIndex})">
                <strong>${letters[displayIdx]}.</strong>
                <span>${escapeHtml(opt.text)}</span>
              </div>
            `).join("")}
          </div>
        </div>
      `;
    } else {
      const val = session.answers[q.id] || "";
      const wordCount = val.trim() ? val.trim().split(/\s+/).length : 0;
      const minWords = Number(q.minWords || 0);
      const minHeight = Number(q.minHeight || 150);
      const wcLabel = minWords > 0
        ? `Số từ: <strong>${wordCount}</strong> / tối thiểu ${minWords} từ`
        : `Số ký tự: ${val.length}`;
      const promptHtml = q.richPromptHtml
        ? `<div class="question-rich-prompt">${q.richPromptHtml}</div>`
        : `<div class="question-text">${escapeHtml(q.text)}</div>`;

      return groupBanner + `
        <div class="question-card" id="qcard-${q.id}">
          <div class="question-header">
            <span class="question-num">${q.customLabel ? escapeHtml(q.customLabel) : `Câu ${idx + 1} (Tự luận - ${q.points} điểm)`}</span>
            <span class="badge badge-amber">Tự luận (${q.points} điểm)</span>
          </div>
          ${promptHtml}
          <textarea class="essay-textarea" style="min-height:${minHeight}px;" placeholder="Nhập bài viết của em tại đây..."
            oninput="updateEssayAnswer('${q.id}', this.value)">${escapeHtml(val)}</textarea>
          <div class="essay-tools">
            <span class="muted" id="wordCount-${q.id}" data-minwords="${minWords}">${wcLabel}</span>
          </div>
        </div>
      `;
    }
  }).join("");
}

function selectMcqOption(qId, origOptIdx) {
  if (!session || session.submitted) return;
  session.answers[qId] = origOptIdx;
  const card = document.getElementById(`qcard-${qId}`);
  const items = card.querySelectorAll(".option-item");
  items.forEach(el => el.classList.toggle("selected", Number(el.dataset.origIndex) === origOptIdx));
  renderQuestionPalette();
  saveDraft();
}

let activeRecorder = null;
let activeRecStream = null;
let activeRecTimer = null;
let activeRecChunks = [];

async function startSpeakingRecord(qId) {
  if (!session || session.submitted) return;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    alert("Trình duyệt không hỗ trợ ghi âm micro! Hãy dùng Chrome/Safari bản mới.");
    return;
  }
  if (activeRecorder && activeRecorder.state === "recording") {
    alert("Vui lòng bấm Dừng ghi âm câu đang thu trước!");
    return;
  }

  // Pause anti-cheat briefly while browser asks for Microphone permission
  const prevArmed = session.antiCheatArmed;
  session.antiCheatArmed = false;
  try {
    activeRecStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (err) {
    setTimeout(() => { if (session && !session.submitted) session.antiCheatArmed = prevArmed; }, 500);
    alert("Không thể truy cập Micro! Vui lòng cho phép quyền Micro trên trình duyệt.");
    return;
  }
  setTimeout(() => { if (session && !session.submitted) session.antiCheatArmed = prevArmed; }, 600);

  activeRecChunks = [];
  const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
    ? "audio/webm;codecs=opus"
    : (MediaRecorder.isTypeSupported("audio/mp4") ? "audio/mp4" : "");
  activeRecorder = mimeType
    ? new MediaRecorder(activeRecStream, { mimeType, audioBitsPerSecond: 32000 })
    : new MediaRecorder(activeRecStream);

  activeRecorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) activeRecChunks.push(e.data);
  };

  activeRecorder.onstop = () => {
    clearInterval(activeRecTimer);
    if (activeRecStream) {
      activeRecStream.getTracks().forEach(t => t.stop());
      activeRecStream = null;
    }
    const blob = new Blob(activeRecChunks, { type: activeRecorder.mimeType || "audio/webm" });
    const reader = new FileReader();
    reader.onload = () => {
      if (!session) return;
      session.audioAnswers[qId] = reader.result;
      renderExamQuestions();
      renderQuestionPalette();
      saveDraft();
    };
    reader.readAsDataURL(blob);
  };

  activeRecorder.start();
  document.getElementById(`btnRecStart-${qId}`)?.classList.add("hidden");
  document.getElementById(`btnRecStop-${qId}`)?.classList.remove("hidden");

  let sec = 0;
  const statusEl = document.getElementById(`recStatus-${qId}`);
  if (statusEl) statusEl.innerHTML = `<span style="color:#dc2626;">🔴 Đang ghi âm... 00:00</span>`;
  activeRecTimer = setInterval(() => {
    sec++;
    const mm = String(Math.floor(sec / 60)).padStart(2, "0");
    const ss = String(sec % 60).padStart(2, "0");
    if (statusEl) statusEl.innerHTML = `<span style="color:#dc2626;">🔴 Đang ghi âm... ${mm}:${ss}</span>`;
  }, 1000);
}

function stopSpeakingRecord(qId) {
  if (activeRecorder && activeRecorder.state === "recording") {
    activeRecorder.stop();
  }
}

function updateEssayAnswer(qId, text) {
  if (!session || session.submitted) return;
  session.answers[qId] = text;
  const wc = document.getElementById(`wordCount-${qId}`);
  if (wc) {
    const minW = Number(wc.dataset.minwords || 0);
    if (minW > 0) {
      const words = text.trim() ? text.trim().split(/\s+/).length : 0;
      wc.innerHTML = `Số từ: <strong style="color:${words >= minW ? "#16a34a" : "#d97706"};">${words}</strong> / tối thiểu ${minW} từ`;
    } else {
      wc.textContent = `Số ký tự: ${text.length}`;
    }
  }
  renderQuestionPalette();
  saveDraft();
}

function handleEssayImage(qId, input) {
  const file = input.files?.[0];
  if (!file || !session || session.submitted) return;
  const reader = new FileReader();
  reader.onload = (e) => {
    session.essayImages[qId] = e.target.result;
    const examRoomEl = document.getElementById("view-exam-room");
  if (examRoomEl) {
    examRoomEl.style.opacity = "1";
    examRoomEl.classList.toggle("no-copy-mode", Boolean(exam.antiCheat?.disableCopyPaste));
  }
  renderExamQuestions();
    renderQuestionPalette();
    saveDraft();
  };
  reader.readAsDataURL(file);
}

function renderQuestionPalette() {
  const palette = document.getElementById("questionPalette");
  let doneCount = 0;

  palette.innerHTML = session.questions.map((q, idx) => {
    const ans = session.answers[q.id];
    const hasImg = Boolean(session.essayImages[q.id]);
    const hasAudio = Boolean(session.audioAnswers?.[q.id]);
    const isDone = q.type === "mcq"
      ? ans !== undefined && ans !== null
      : (q.type === "speaking" ? hasAudio : ((typeof ans === "string" && ans.trim().length > 0) || hasImg));
    if (isDone) doneCount++;
    return `<button type="button" class="palette-btn ${isDone ? "answered" : ""}" onclick="scrollToQuestion('${q.id}')">${idx + 1}</button>`;
  }).join("");

  document.getElementById("progressSummary").textContent =
    `Đã làm: ${doneCount} / ${session.questions.length} câu`;
}

function scrollToQuestion(qId) {
  document.getElementById(`qcard-${qId}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
}

async function sendExamHeartbeat() {
  if (!session || session.submitted || !navigator.onLine) return;
  try {
    let answeredCount = 0;
    session.questions.forEach(q => {
      const ans = session.answers[q.id];
      const isDone = q.type === "mcq"
        ? ans !== undefined && ans !== null
        : (typeof ans === "string" && ans.trim().length > 0);
      if (isDone) answeredCount++;
    });
    await fetch("/api/heartbeat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        examId: session.exam.id,
        classId: session.classId,
        studentId: session.studentId,
        studentName: session.studentName,
        studentClass: session.studentClass,
        startedAt: session.startedAt,
        lastSeenAt: new Date().toISOString(),
        answeredCount,
        totalCount: session.questions.length
      })
    });
  } catch (e) {}
}

function updateTimerDisplay() {
  const m = Math.floor(session.remainingSec / 60);
  const s = session.remainingSec % 60;
  const display = `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  document.getElementById("timerDisplay").textContent = display;
  document.getElementById("timerBox").classList.toggle("urgent", session.remainingSec <= 60);
}

function saveDraft() {
  if (!session) return;
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify({
      id: session.id,
      examId: session.exam.id,
      answers: session.answers
    }));
  } catch (e) { /* ignore quota */ }
}

// -------------------- ANTI-CHEAT SYSTEM --------------------
function setupAntiCheatListeners() {
  const isMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
  let hiddenCheckTimer = null;

  // 1. Tab switch / minimize browser / switch to another app
  // Wait 700ms to ensure it's a real tab/app switch, not a brief notification flicker, keyboard popup, or screen swipe
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      if (hiddenCheckTimer) clearTimeout(hiddenCheckTimer);
      hiddenCheckTimer = setTimeout(() => {
        if (document.hidden) {
          handleViolation("Chuyển tab hoặc thu nhỏ trình duyệt");
        }
      }, 700);
    } else if (hiddenCheckTimer) {
      clearTimeout(hiddenCheckTimer);
      hiddenCheckTimer = null;
    }
  });

  // 2. Window loses focus & Fullscreen/Window shrink (Desktop)
  if (!isMobile) {
    window.addEventListener("blur", () => {
      setTimeout(() => {
        const activeTag = document.activeElement?.tagName;
        if (!document.hasFocus() && activeTag !== "INPUT" && activeTag !== "TEXTAREA") {
          handleViolation("Rời khỏi cửa sổ trình duyệt");
        }
      }, 450);
    });

    // 3. Exiting fullscreen
    document.addEventListener("fullscreenchange", () => {
      if (!document.fullscreenElement && session && session.antiCheatArmed && !session.submitted) {
        if (session.exam.antiCheat?.requireFullscreen) {
          handleViolation("Thoát chế độ toàn màn hình");
        }
      }
    });

    // 3b. Shrinking/resizing browser window (split-screen cheating)
    let resizeTimer = null;
    window.addEventListener("resize", () => {
      if (!session || !session.antiCheatArmed || session.submitted) return;
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (!session || !session.antiCheatArmed || session.submitted) return;
        const tooSmallW = window.outerWidth < window.screen.availWidth * 0.78;
        const tooSmallH = window.outerHeight < window.screen.availHeight * 0.75;
        if (tooSmallW || tooSmallH) {
          handleViolation("Thu nhỏ kích thước màn hình làm bài");
        }
      }, 350);
    });
  }

  // 4. Closing tab or exiting browser -> immediate beacon submit (ignore bfcache/persisted pauses)
  const handleExit = (e) => {
    if (e && e.persisted) return;
    if (session && !session.submitted && session.exam.antiCheat?.autoSubmitOnLeave) {
      const payload = buildSubmissionPayload(true, "Thoát trình duyệt / Đóng tab");
      session.submitted = true;
      if (navigator.sendBeacon) {
        const blob = new Blob([JSON.stringify(payload)], { type: "application/json" });
        navigator.sendBeacon("/api/submissions", blob);
      }
    }
  };
  window.addEventListener("pagehide", handleExit);
  window.addEventListener("beforeunload", handleExit);

  // 5. Block copy / paste / cut / drop / selectstart / right-click / DevTools shortcuts during exam
  const blockAction = (e) => {
    if (session && !session.submitted && session.exam.antiCheat?.disableCopyPaste) {
      e.preventDefault();
    }
  };
  document.addEventListener("contextmenu", blockAction);
  document.addEventListener("copy", blockAction);
  document.addEventListener("paste", blockAction);
  document.addEventListener("cut", blockAction);
  document.addEventListener("drop", blockAction);
  document.addEventListener("selectstart", (e) => {
    if (session && !session.submitted && session.exam.antiCheat?.disableCopyPaste) {
      const tag = e.target?.tagName;
      if (tag !== "INPUT" && tag !== "TEXTAREA") {
        e.preventDefault();
      }
    }
  });
  document.addEventListener("keydown", (e) => {
    if (!session || session.submitted || !session.exam.antiCheat?.disableCopyPaste) return;
    const k = e.key.toUpperCase();
    const isScreenshotKey =
      e.key === "PrintScreen" ||
      (e.metaKey && e.shiftKey && ["3", "4", "5", "S"].includes(k)) ||
      (e.ctrlKey && e.shiftKey && k === "S");
    if (
      isScreenshotKey ||
      e.key === "F12" ||
      (e.ctrlKey && e.shiftKey && ["I", "J", "C"].includes(k)) ||
      (e.ctrlKey && ["U", "C", "V", "X", "S", "P"].includes(k))
    ) {
      e.preventDefault();
      if (isScreenshotKey) {
        document.getElementById("view-exam-room").style.opacity = "0";
        try { navigator.clipboard?.writeText(""); } catch (err) {}
        handleViolation("Chụp ảnh màn hình");
      }
    }
  });
  document.addEventListener("keyup", (e) => {
    if (!session || session.submitted || !session.exam.antiCheat?.disableCopyPaste) return;
    if (e.key === "PrintScreen") {
      document.getElementById("view-exam-room").style.opacity = "0";
      try { navigator.clipboard?.writeText(""); } catch (err) {}
      handleViolation("Chụp ảnh màn hình (PrintScreen)");
    }
  });
}

let lastViolationTime = 0;

function handleViolation(reason) {
  if (!session || session.submitted || !session.antiCheatArmed) return;
  if (!session.exam.antiCheat?.autoSubmitOnLeave) return;

  // Prevent duplicate triggers (e.g. blur + visibilitychange firing together for 1 switch)
  const now = Date.now();
  if (now - lastViolationTime < 1500) return;
  lastViolationTime = now;

  session.violations++;
  document.getElementById("violationCounter").textContent = `Vi phạm: ${session.violations}`;

  const maxW = Number(session.exam.antiCheat?.maxWarnings ?? 2);
  if (session.violations > maxW) {
    submitExam(true, `Thu bài tự động: ${reason}`);
  } else {
    alert(`⚠️ CẢNH BÁO GIAN LẬN (${session.violations}/${maxW}):\n${reason}\nNếu tái phạm quá ${maxW} lần sẽ bị thu bài ngay lập tức!`);
    const examRoomEl = document.getElementById("view-exam-room");
    if (examRoomEl) examRoomEl.style.opacity = "1";
  }
}

// -------------------- SUBMIT & RESULT --------------------
function confirmManualSubmit() {
  if (!session || session.submitted) return;
  if (confirm("Bạn có chắc chắn muốn nộp bài ngay bây giờ không?")) {
    submitExam(false, "Học sinh tự nộp bài");
  }
}

function buildSubmissionPayload(isAutoCollected, reason) {
  let mcqScore = 0;
  let mcqMax = 0;
  let essayMax = 0;

  session.exam.questions.forEach(q => {
    const pts = Number(q.points || 0);
    if (q.type === "speaking") {
      const audioData = session.audioAnswers?.[q.id] || "";
      const promptHtml = q.richPromptHtml
        ? `<div class="question-rich-prompt">${q.richPromptHtml}</div>`
        : `<div class="question-text">${escapeHtml(q.text)}</div>`;
      return groupBanner + `
        <div class="question-card" id="qcard-${q.id}" style="border-left-color:#7c3aed;">
          <div class="question-header">
            <span class="question-num">${q.customLabel ? escapeHtml(q.customLabel) : `Câu ${idx + 1} (Nói / Ghi âm - ${q.points} điểm)`}</span>
            <span class="badge" style="background:#ede9fe; color:#6d28d9;">🎙️ Nói (Ghi âm)</span>
          </div>
          ${promptHtml}
          <div style="background:#f8fafc; border:1.5px dashed #a78bfa; border-radius:10px; padding:1rem; margin-top:0.6rem;">
            <div style="display:flex; gap:0.6rem; flex-wrap:wrap; align-items:center;">
              <button type="button" class="btn btn-primary btn-sm" id="btnRecStart-${q.id}" onclick="startSpeakingRecord('${q.id}')">🎙️ ${audioData ? "Ghi âm lại" : "Bắt đầu ghi âm"}</button>
              <button type="button" class="btn btn-danger btn-sm hidden" id="btnRecStop-${q.id}" onclick="stopSpeakingRecord('${q.id}')">⏹️ Dừng ghi âm</button>
              <span id="recStatus-${q.id}" class="muted" style="font-weight:600;">${audioData ? "✅ Đã có bản ghi âm (nghe lại bên dưới)" : "Chưa ghi âm"}</span>
            </div>
            ${audioData ? `<audio controls src="${audioData}" style="width:100%; margin-top:0.75rem;"></audio>` : ""}
          </div>
        </div>
      `;
    } else if (q.type === "mcq") {
      mcqMax += pts;
      if (session.answers[q.id] === q.correctIndex) {
        mcqScore += pts;
      }
    } else {
      essayMax += pts;
    }
  });

  return {
    id: session.id,
    examId: session.exam.id,
    examTitle: session.exam.title,
    classId: session.classId,
    studentId: session.studentId,
    studentName: session.studentName,
    studentClass: session.studentClass,
    allowRetake: false,
    answers: session.answers,
    essayImages: session.essayImages,
    audioAnswers: session.audioAnswers,
    mcqScore,
    mcqMax,
    essayScore: essayMax === 0 ? 0 : null, // null = chờ giáo viên chấm
    essayMax,
    essayGrades: {},
    teacherFeedback: "",
    totalScore: essayMax === 0 ? mcqScore : mcqScore,
    maxScore: mcqMax + essayMax,
    autoCollected: isAutoCollected,
    submitReason: reason,
    violations: session.violations,
    startedAt: session.startedAt,
    submittedAt: new Date().toISOString()
  };
}

async function submitExam(isAutoCollected, reason) {
  if (!session || session.submitted) return;
  session.submitted = true;
  clearInterval(session.timerId);
  if (session.syncTimerId) clearInterval(session.syncTimerId);

  if (document.fullscreenElement) {
    try { await document.exitFullscreen(); } catch (e) {}
  }

  const payload = buildSubmissionPayload(isAutoCollected, reason);

  let finalPayload = payload;
  let sentOk = false;
  for (let attempt = 1; attempt <= 3 && !sentOk; attempt++) {
    try {
      const res = await fetch("/api/submissions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      if (res.ok) {
        sentOk = true;
        localStorage.removeItem(DRAFT_KEY);
        localStorage.removeItem("olm_pending_failed_sub");
        // Auto AI grade essays on submit if enabled and exam has essay questions
        if (payload.essayMax > 0) {
          try {
            const setRes = await fetch("/api/settings");
            const setData = await setRes.json();
            if (setData?.aiAutoGradeOnSubmit) {
              const aiRes = await fetch("/api/ai-grade", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ submissionId: payload.id })
              });
              if (aiRes.ok) finalPayload = await aiRes.json();
            }
          } catch (aiErr) {}
        }
      }
    } catch (err) {
      if (attempt < 3) await new Promise(r => setTimeout(r, 1000));
    }
  }
  if (!sentOk) {
    try { localStorage.setItem("olm_pending_failed_sub", JSON.stringify(payload)); } catch (e) {}
    window.__pendingFailedSub = payload;
  }

  renderResultView(finalPayload, sentOk);
  showView("result");
}

function viewReleasedSubmission(subId) {
  const sub = submissions.find(s => s.id === subId);
  if (!sub) return;
  renderResultView(sub);
  showView("result");
}

async function retrySubmitPending() {
  let sub = window.__pendingFailedSub;
  if (!sub) {
    try { sub = JSON.parse(localStorage.getItem("olm_pending_failed_sub") || "null"); } catch (e) {}
  }
  if (!sub) return;
  try {
    const res = await fetch("/api/submissions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(sub)
    });
    if (!res.ok) throw new Error("Server chưa nhận được");
    localStorage.removeItem(DRAFT_KEY);
    localStorage.removeItem("olm_pending_failed_sub");
    window.__pendingFailedSub = null;
    alert("✅ Đã gửi bài lên máy chủ thành công!");
    renderResultView(sub, true);
  } catch (e) {
    alert("⚠️ Mạng vẫn chưa ổn định. Hãy kiểm tra lại 4G/Wi-Fi rồi bấm Thử gửi lại!");
  }
}

function downloadSubmissionBackup() {
  let sub = window.__pendingFailedSub;
  if (!sub) {
    try { sub = JSON.parse(localStorage.getItem("olm_pending_failed_sub") || "null"); } catch (e) {}
  }
  if (!sub) return;
  const lines = [
    `Họ tên: ${sub.studentName} - Lớp: ${sub.studentClass}`,
    `Đề thi: ${sub.examTitle}`,
    `Thời gian: ${formatDateTime(sub.submittedAt)}`,
    "----------------------------------------"
  ];
  Object.entries(sub.answers || {}).forEach(([k, v]) => {
    lines.push(`${k}: ${v}`);
  });
  const blob = new Blob([lines.join("\n\n")], { type: "text/plain;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `BaiLam_${sub.studentName}_${sub.studentClass}.txt`;
  a.click();
  URL.revokeObjectURL(url);
}

function renderResultView(sub, sentOk = true) {
  const card = document.getElementById("resultCard");
  const isCheated = sub.autoCollected && sub.submitReason.includes("Thu bài tự động");
  const exam = exams.find(e => e.id === sub.examId) || session?.exam;
  const allowViewScore = Boolean(sub.releasedToStudent) || exam?.allowViewScore !== false;
  const allowReviewPaper = Boolean(sub.releasedToStudent) || Boolean(exam?.allowReviewPaper);
  const letters = ["A", "B", "C", "D", "E", "F"];

  if (!sentOk) {
    card.innerHTML = `
      <div class="result-banner cheated">
        <h2>⚠️ LỖI MẠNG KHI NỘP BÀI</h2>
        <p>Máy chủ chưa nhận được bài làm của em. <strong>Bài làm vẫn đang được giữ an toàn trên máy em!</strong></p>
      </div>
      <p><strong>Học sinh:</strong> ${escapeHtml(sub.studentName)} — <strong>Lớp:</strong> ${escapeHtml(sub.studentClass)}</p>
      <div style="display:flex; gap:0.8rem; flex-wrap:wrap; margin-top:1.2rem;">
        <button class="btn btn-primary" onclick="retrySubmitPending()">🔄 Thử gửi lại bài ngay</button>
        <button class="btn btn-outline" onclick="downloadSubmissionBackup()">💾 Tải bản sao bài làm (.txt)</button>
      </div>
    `;
    return;
  }

  const fmt = (n) => Math.round(Number(n || 0) * 100) / 100;
  const hasPendingEssay = sub.essayMax > 0 && sub.essayScore === null;
  const totalDisplay = hasPendingEssay
    ? `${fmt(sub.mcqScore)} / ${fmt(sub.maxScore)} <div style="font-size:0.78rem; font-weight:600; color:#d97706;">(Tạm tính, chờ chấm TL)</div>`
    : `${fmt(sub.totalScore)} / ${fmt(sub.maxScore)}`;

  const scoreHtml = allowViewScore ? `
    <div class="score-grid" style="grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));">
      <div class="score-box" style="background:#f0fdf4; border-color:#86efac;">
        <div class="muted"><strong>Tổng điểm</strong></div>
        <div class="num" style="color:#15803d;">${totalDisplay}</div>
      </div>
      <div class="score-box">
        <div class="muted">Thời gian nộp</div>
        <div style="font-weight:700; margin-top:0.5rem;">${formatDateTime(sub.submittedAt)}</div>
      </div>
    </div>
  ` : `
    <div class="exam-meta-box" style="margin:1.2rem 0;">
      🔒 <strong>Chế độ ẩn kết quả:</strong> Bài làm của em đã được ghi nhận lúc <strong>${formatDateTime(sub.submittedAt)}</strong>. Điểm số sẽ do Giáo viên công bố sau.
    </div>
  `;

  let reviewHtml = "";
  if (allowReviewPaper && exam) {
    reviewHtml = `
      <hr class="divider" />
      <h3 style="margin-bottom:0.8rem;">📄 Xem lại bài làm của em</h3>
      ${exam.questions.map((q, idx) => {
        const ans = sub.answers?.[q.id];
        if (q.type === "speaking") {
      const audioData = session.audioAnswers?.[q.id] || "";
      const promptHtml = q.richPromptHtml
        ? `<div class="question-rich-prompt">${q.richPromptHtml}</div>`
        : `<div class="question-text">${escapeHtml(q.text)}</div>`;
      return groupBanner + `
        <div class="question-card" id="qcard-${q.id}" style="border-left-color:#7c3aed;">
          <div class="question-header">
            <span class="question-num">${q.customLabel ? escapeHtml(q.customLabel) : `Câu ${idx + 1} (Nói / Ghi âm - ${q.points} điểm)`}</span>
            <span class="badge" style="background:#ede9fe; color:#6d28d9;">🎙️ Nói (Ghi âm)</span>
          </div>
          ${promptHtml}
          <div style="background:#f8fafc; border:1.5px dashed #a78bfa; border-radius:10px; padding:1rem; margin-top:0.6rem;">
            <div style="display:flex; gap:0.6rem; flex-wrap:wrap; align-items:center;">
              <button type="button" class="btn btn-primary btn-sm" id="btnRecStart-${q.id}" onclick="startSpeakingRecord('${q.id}')">🎙️ ${audioData ? "Ghi âm lại" : "Bắt đầu ghi âm"}</button>
              <button type="button" class="btn btn-danger btn-sm hidden" id="btnRecStop-${q.id}" onclick="stopSpeakingRecord('${q.id}')">⏹️ Dừng ghi âm</button>
              <span id="recStatus-${q.id}" class="muted" style="font-weight:600;">${audioData ? "✅ Đã có bản ghi âm (nghe lại bên dưới)" : "Chưa ghi âm"}</span>
            </div>
            ${audioData ? `<audio controls src="${audioData}" style="width:100%; margin-top:0.75rem;"></audio>` : ""}
          </div>
        </div>
      `;
    } else if (q.type === "mcq") {
          const isRight = ans === q.correctIndex;
          return `
            <div class="editor-q-card">
              <div><strong>Câu ${idx + 1}:</strong> ${escapeHtml(q.text)}</div>
              <div style="margin-top:0.4rem;">
                Em chọn: <strong>${ans !== undefined ? `${letters[ans]}. ${escapeHtml(q.options[ans])}` : "Chưa trả lời"}</strong>
                ${allowViewScore ? ` — <span class="badge ${isRight ? "badge-green" : "badge-red"}">${isRight ? "Đúng" : `Sai (Đáp án đúng: ${letters[q.correctIndex]}. ${escapeHtml(q.options[q.correctIndex])})`}</span>` : ""}
              </div>
            </div>
          `;
        } else if (q.type === "speaking") {
          const audioUrl = sub.audioAnswers?.[q.id] || "";
          const aiComment = sub.aiComments?.[q.id] || "";
          return `
            <div class="editor-q-card">
              <div><strong>Câu ${idx + 1} (🎙️ Nói / Ghi âm):</strong> ${escapeHtml(q.text)}</div>
              ${audioUrl ? `<audio controls src="${audioUrl}" style="width:100%; margin-top:0.5rem;"></audio>` : `<div class="muted" style="margin-top:0.4rem;"><em>Chưa ghi âm</em></div>`}
              ${aiComment ? `<div class="muted" style="color:#0369a1; margin-top:0.45rem;">🤖 <strong>Nhận xét & Gợi ý:</strong> ${escapeHtml(aiComment)}</div>` : ""}
            </div>
          `;
        } else {
          const corrections = sub.aiCorrections?.[q.id] || [];
          const aiComment = sub.aiComments?.[q.id] || "";
          return `
            <div class="editor-q-card">
              <div><strong>Câu ${idx + 1} (Tự luận):</strong> ${escapeHtml(q.text)}</div>
              <div style="background:#fff; padding:0.75rem; border:1px solid var(--border); border-radius:6px; margin-top:0.4rem; white-space:pre-wrap; line-height:1.7;">
                ${ans ? renderAnnotatedEssayHtml(ans, corrections) : "<em class='muted'>Bỏ trống</em>"}
              </div>
              ${renderCorrectionsListHtml(corrections)}
              ${aiComment ? `<div class="muted" style="color:#0369a1; margin-top:0.45rem;">🤖 <strong>Nhận xét & Gợi ý:</strong> ${escapeHtml(aiComment)}</div>` : ""}
            </div>
          `;
        }
      }).join("")}
    `;
  } else if (!allowReviewPaper) {
    reviewHtml = `<p class="muted" style="margin-top:0.8rem;">🔒 Giáo viên đang tắt chế độ xem lại bài làm sau khi nộp.</p>`;
  }

  card.innerHTML = `
    <div class="result-banner ${isCheated ? "cheated" : "clean"}">
      <h2>${isCheated ? "🚨 BÀI THI ĐÃ BỊ THU TỰ ĐỘNG" : "✅ ĐÃ NỘP BÀI THÀNH CÔNG"}</h2>
      <p><strong>Lý do:</strong> ${escapeHtml(sub.submitReason)}</p>
    </div>
    <p><strong>Học sinh:</strong> ${escapeHtml(sub.studentName)} — <strong>Lớp:</strong> ${escapeHtml(sub.studentClass)}</p>
    <p><strong>Đề thi:</strong> ${escapeHtml(sub.examTitle)}</p>
    ${scoreHtml}
    ${reviewHtml}
    <div style="text-align:center; margin-top:1.5rem;">
      <button class="btn btn-primary" onclick="goHome()">Về trang chủ</button>
    </div>
  `;
}

// -------------------- TEACHER DASHBOARD --------------------
function openTeacherAuth() {
  document.getElementById("teacherPinInput").value = "";
  openModal("teacherPinModal");
  setTimeout(() => document.getElementById("teacherPinInput").focus(), 100);
}

async function verifyTeacherPin() {
  const pin = document.getElementById("teacherPinInput").value.trim();
  if (pin !== TEACHER_PIN) {
    alert("Mã PIN không đúng! (Mặc định: 123456)");
    return;
  }
  closeModal("teacherPinModal");
  await loadData();
  renderTeacherExams();
  renderTeacherClasses();
  renderFilterClassSelect();
  renderFilterExamSelect();
  renderSubmissionsTable();
  showView("teacher");
}

async function switchTeacherTab(tab) {
  document.getElementById("tabBtnExams").classList.toggle("active", tab === "exams");
  document.getElementById("tabBtnClasses").classList.toggle("active", tab === "classes");
  document.getElementById("tabBtnSubmissions").classList.toggle("active", tab === "submissions");
  document.getElementById("tabBtnMonitor").classList.toggle("active", tab === "monitor");
  document.getElementById("teacherTabExams").classList.toggle("hidden", tab !== "exams");
  document.getElementById("teacherTabClasses").classList.toggle("hidden", tab !== "classes");
  document.getElementById("teacherTabSubmissions").classList.toggle("hidden", tab !== "submissions");
  document.getElementById("teacherTabMonitor").classList.toggle("hidden", tab !== "monitor");
  if (tab === "submissions") {
    await loadData();
    renderFilterClassSelect();
    renderFilterExamSelect();
    renderSubmissionsTable();
  } else if (tab === "monitor") {
    await refreshMonitorTab();
  }
}

// -------------------- CLASS EXAM MONITOR --------------------
async function refreshMonitorTab() {
  try {
    const [, actRes] = await Promise.all([
      loadData(),
      fetch("/api/active-sessions")
    ]);
    activeSessions = await actRes.json();
    if (!Array.isArray(activeSessions)) activeSessions = [];
  } catch (e) {
    activeSessions = [];
  }
  renderMonitorSelects();
  renderMonitorTable();
}

function renderMonitorSelects() {
  const clsSel = document.getElementById("monitorClassSelect");
  const exSel = document.getElementById("monitorExamSelect");
  const prevCls = clsSel.value;
  const prevEx = exSel.value;

  clsSel.innerHTML = classes.map(c => `<option value="${c.id}">Lớp ${escapeHtml(c.name)} (${(c.students || []).length} HS)</option>`).join("");
  exSel.innerHTML = exams.map(e => `<option value="${e.id}">${escapeHtml(e.title)}</option>`).join("");

  if (prevCls && classes.some(c => c.id === prevCls)) clsSel.value = prevCls;
  if (prevEx && exams.some(e => e.id === prevEx)) exSel.value = prevEx;
}

function renderMonitorTable() {
  const classId = document.getElementById("monitorClassSelect").value;
  const examId = document.getElementById("monitorExamSelect").value;
  const cls = classes.find(c => c.id === classId);
  const tbody = document.getElementById("monitorTableBody");
  const summaryEl = document.getElementById("monitorSummaryCards");

  if (!cls || !examId) {
    summaryEl.innerHTML = "";
    tbody.innerHTML = `<tr><td colspan="5" class="muted" style="text-align:center;">Vui lòng chọn lớp và đề thi.</td></tr>`;
    return;
  }

  const fmt = (n) => Math.round(Number(n || 0) * 100) / 100;
  let submittedCount = 0;
  let inProgressCount = 0;
  let notStartedCount = 0;

  const rowsHtml = (cls.students || []).map((st, idx) => {
    const stuSubs = submissions.filter(s => s.examId === examId && (s.studentId === st.id || (s.studentName === st.name && s.studentClass === cls.name)));
    const latestSub = stuSubs.length > 0 ? stuSubs[stuSubs.length - 1] : null;
    const act = activeSessions.find(a => a.examId === examId && a.studentId === st.id);

    if (latestSub && !latestSub.allowRetake) {
      submittedCount++;
      const isCheated = latestSub.autoCollected && latestSub.submitReason.includes("Thu bài tự động");
      const badge = isCheated
        ? `<span class="badge badge-red">${escapeHtml(latestSub.submitReason)}</span>`
        : `<span class="badge badge-green">✅ Đã nộp bài</span>`;
      return `
        <tr>
          <td>${idx + 1}</td>
          <td><strong>${escapeHtml(st.name)}</strong></td>
          <td>${badge}</td>
          <td><strong>${fmt(latestSub.totalScore)} / ${fmt(latestSub.maxScore)} điểm</strong></td>
          <td>Nộp lúc ${formatDateTime(latestSub.submittedAt)}</td>
        </tr>
      `;
    } else if (act) {
      inProgressCount++;
      return `
        <tr style="background:#f0f9ff;">
          <td>${idx + 1}</td>
          <td><strong>${escapeHtml(st.name)}</strong></td>
          <td><span class="badge badge-blue">✍️ Đang làm bài</span></td>
          <td>Đã làm ${act.answeredCount || 0} / ${act.totalCount || "?"} câu</td>
          <td>Vào lúc ${formatDateTime(act.startedAt)}</td>
        </tr>
      `;
    } else {
      notStartedCount++;
      return `
        <tr>
          <td>${idx + 1}</td>
          <td>${escapeHtml(st.name)}</td>
          <td><span class="badge" style="background:#e2e8f0; color:#475569;">⏳ Chưa vào thi</span></td>
          <td class="muted">—</td>
          <td class="muted">—</td>
        </tr>
      `;
    }
  }).join("");

  const total = (cls.students || []).length;
  summaryEl.innerHTML = `
    <div class="score-box" style="background:#f0fdf4; border-color:#86efac;">
      <div class="muted"><strong>✅ Đã nộp bài</strong></div>
      <div class="num" style="color:#15803d;">${submittedCount} / ${total}</div>
    </div>
    <div class="score-box" style="background:#f0f9ff; border-color:#7dd3fc;">
      <div class="muted"><strong>✍️ Đang làm bài</strong></div>
      <div class="num" style="color:#0369a1;">${inProgressCount} / ${total}</div>
    </div>
    <div class="score-box" style="background:#f8fafc; border-color:#cbd5e1;">
      <div class="muted"><strong>⏳ Chưa vào thi</strong></div>
      <div class="num" style="color:#475569;">${notStartedCount} / ${total}</div>
    </div>
  `;

  tbody.innerHTML = rowsHtml || `<tr><td colspan="5" class="muted" style="text-align:center;">Lớp chưa có học sinh.</td></tr>`;
}

function renderTeacherExams() {
  const container = document.getElementById("teacherExamsList");
  if (exams.length === 0) {
    container.innerHTML = `<p class="muted">Chưa có đề thi nào. Hãy bấm "+ Tạo đề thi mới".</p>`;
    return;
  }

  container.innerHTML = exams.map(exam => {
    const mcq = exam.questions.filter(q => q.type === "mcq").length;
    const essay = exam.questions.filter(q => q.type === "essay").length;
    const assignedNames = (!exam.assignedClassIds || exam.assignedClassIds.length === 0)
      ? "Tất cả các lớp"
      : exam.assignedClassIds.map(cid => classes.find(c => c.id === cid)?.name || cid).join(", ");

    return `
      <div class="exam-card">
        <div>
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.4rem;">
            <span class="badge ${exam.isOpen ? "badge-green" : "badge-red"}">${exam.isOpen ? "Đang mở" : "Đã đóng"}</span>
            <span class="muted">Mã: <strong>${escapeHtml(exam.code)}</strong></span>
          </div>
          <h3>${escapeHtml(exam.title)}</h3>
          <p class="muted">${escapeHtml(exam.subject)} • ${exam.durationMinutes} phút • ${mcq} TN + ${essay} TL</p>
          <p class="muted" style="margin-top:0.3rem;"><strong>Giao cho lớp:</strong> ${escapeHtml(assignedNames)}</p>
        </div>
        <div class="exam-card-actions">
          <button class="btn btn-primary btn-sm" onclick="openAssignModal('${exam.id}')">📤 Giao đề online</button>
          <button class="btn btn-outline btn-sm" onclick="openExamEditor('${exam.id}')">⚙️ Cài đặt nâng cao</button>
          <button class="btn btn-ghost btn-sm" onclick="toggleExamOpen('${exam.id}')">${exam.isOpen ? "Đóng đề" : "Mở đề"}</button>
          <button class="btn btn-danger btn-sm" onclick="deleteExam('${exam.id}')">Xóa</button>
        </div>
      </div>
    `;
  }).join("");
}

// -------------------- CLASS MANAGEMENT --------------------
function renderTeacherClasses() {
  const container = document.getElementById("teacherClassesList");
  if (classes.length === 0) {
    container.innerHTML = `<p class="muted">Chưa có lớp học nào. Hãy bấm "+ Tạo lớp học".</p>`;
    return;
  }

  container.innerHTML = classes.map(cls => {
    const stuCount = (cls.students || []).length;
    const preview = (cls.students || []).slice(0, 5).map(s => escapeHtml(s.name)).join(", ");
    return `
      <div class="exam-card">
        <div>
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.4rem;">
            <span class="badge badge-blue">${stuCount} học sinh</span>
          </div>
          <h3>Lớp ${escapeHtml(cls.name)}</h3>
          <p class="muted" style="margin-top:0.3rem;">${preview || "Chưa có học sinh"}${stuCount > 5 ? "..." : ""}</p>
        </div>
        <div class="exam-card-actions">
          <button class="btn btn-outline btn-sm" onclick="openClassEditor('${cls.id}')">Sửa danh sách HS</button>
          <button class="btn btn-danger btn-sm" onclick="deleteClass('${cls.id}')">Xóa lớp</button>
        </div>
      </div>
    `;
  }).join("");
}

function openClassEditor(classId = null) {
  editingClassId = classId;
  if (classId) {
    const cls = classes.find(c => c.id === classId);
    document.getElementById("classEditorTitle").textContent = `Chỉnh sửa Lớp ${cls.name}`;
    document.getElementById("editClassName").value = cls.name;
    document.getElementById("editClassStudents").value = (cls.students || []).map(s => s.name).join("\n");
  } else {
    document.getElementById("classEditorTitle").textContent = "Tạo lớp học mới";
    document.getElementById("editClassName").value = "";
    document.getElementById("editClassStudents").value = "";
  }
  openModal("classEditorModal");
}

async function saveClassFromEditor() {
  const name = document.getElementById("editClassName").value.trim();
  const rawLines = document.getElementById("editClassStudents").value
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean);

  if (!name) {
    alert("Vui lòng nhập tên lớp!");
    return;
  }

  const existingCls = editingClassId ? classes.find(c => c.id === editingClassId) : null;
  const students = rawLines.map((stuName, idx) => {
    const prev = existingCls?.students?.find(s => s.name === stuName);
    return prev ? prev : { id: `st-${Date.now()}-${idx}`, name: stuName };
  });

  const clsObj = {
    id: editingClassId || ("class-" + Date.now()),
    name,
    students
  };

  await fetch("/api/classes", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(clsObj)
  });

  closeModal("classEditorModal");
  await loadData();
  renderTeacherClasses();
  renderFilterClassSelect();
  renderTeacherExams();
}

async function deleteClass(classId) {
  if (!confirm("Bạn có chắc muốn xóa lớp học này?")) return;
  await fetch(`/api/classes?id=${encodeURIComponent(classId)}`, { method: "DELETE" });
  await loadData();
  renderTeacherClasses();
  renderFilterClassSelect();
}

async function toggleExamOpen(examId) {
  const exam = exams.find(e => e.id === examId);
  if (!exam) return;
  exam.isOpen = !exam.isOpen;
  await fetch("/api/exams", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(exam)
  });
  renderTeacherExams();
}

async function deleteExam(examId) {
  if (!confirm("Bạn có chắc muốn xóa đề thi này?")) return;
  await fetch(`/api/exams?id=${encodeURIComponent(examId)}`, { method: "DELETE" });
  await loadData();
  renderTeacherExams();
}

// -------------------- ASSIGN EXAM ONLINE MODAL (PER-CLASS SCHEDULE & LINKS) --------------------
async function openAssignModal(examId) {
  const exam = exams.find(e => e.id === examId);
  if (!exam) return;
  assigningExamId = examId;
  exam.classSchedules = exam.classSchedules || {};

  document.getElementById("assignExamTitle").textContent = `${exam.title} (Mã: ${exam.code})`;

  assignBaseOrigin = window.location.origin;
  const noticeEl = document.getElementById("assignPublicUrlNotice");
  try {
    const pubRes = await fetch("/api/public-url");
    const pubData = await pubRes.json();
    if (pubData?.url && pubData.url.startsWith("https://")) {
      assignBaseOrigin = pubData.url.replace(/\/+$/, "");
      noticeEl.innerHTML = `🌐 <strong>Đang dùng Link công khai Internet:</strong> Học sinh ở nhà dùng 4G/Wi-Fi đều vào làm bài được!`;
      noticeEl.style.background = "#f0fdf4";
      noticeEl.style.borderColor = "#86efac";
    } else if (assignBaseOrigin.includes("localhost") || assignBaseOrigin.includes("127.0.0.1")) {
      noticeEl.innerHTML = `⚠️ <strong>Lưu ý:</strong> Link <code>localhost</code> chỉ chạy trên máy bạn. Hãy chạy file <code>mo-link-online.bat</code> để lấy link <code>https://...</code> gửi cho học sinh qua Zalo.`;
      noticeEl.style.background = "#fff7ed";
      noticeEl.style.borderColor = "#fed7aa";
    } else {
      noticeEl.innerHTML = `🌐 <strong>Link đang dùng:</strong> ${escapeHtml(assignBaseOrigin)}`;
    }
  } catch (e) {
    noticeEl.innerHTML = "";
  }

  const targetSel = document.getElementById("assignTargetSelect");
  targetSel.innerHTML =
    classes.map(c => `<option value="${c.id}">Lớp ${escapeHtml(c.name)} (${(c.students || []).length} HS)</option>`).join("") +
    `<option value="free">Thi tự do (HS tự nhập Họ tên & Lớp)</option>`;

  document.getElementById("assignExamIsOpen").checked = Boolean(exam.isOpen);
  document.getElementById("assignTeacherPhoneLinkInput").value = `${assignBaseOrigin}/?gv=1`;
  document.getElementById("copyLinkToast").classList.add("hidden");
  const curExtra = Number(exam.extraMinutes || 0);
  document.getElementById("assignExtraMinutesStatus").textContent = curExtra > 0 ? `Đã cộng thêm: +${curExtra} phút` : "Chưa cộng thêm giờ";

  onAssignTargetChange();
  renderAssignScheduleSummary(exam);
  openModal("assignExamModal");
}

function getTargetLink(examId, targetKey) {
  if (targetKey === "free") {
    return `${assignBaseOrigin}/?exam=${encodeURIComponent(examId)}&mode=free`;
  }
  return `${assignBaseOrigin}/?exam=${encodeURIComponent(examId)}&class=${encodeURIComponent(targetKey)}`;
}

function onAssignTargetChange() {
  const exam = exams.find(e => e.id === assigningExamId);
  if (!exam) return;
  const targetKey = document.getElementById("assignTargetSelect").value;
  const sched = exam.classSchedules?.[targetKey] || {
    startTime: exam.startTime || "",
    endTime: exam.endTime || "",
    enabled: targetKey === "free" ? true : (!exam.assignedClassIds || exam.assignedClassIds.length === 0 || exam.assignedClassIds.includes(targetKey))
  };

  document.getElementById("assignExamStartTime").value = sched.startTime || "";
  document.getElementById("assignExamEndTime").value = sched.endTime || "";
  document.getElementById("assignTargetEnabled").checked = sched.enabled !== false;

  const targetName = targetKey === "free"
    ? "Thi tự do"
    : `Lớp ${classes.find(c => c.id === targetKey)?.name || targetKey}`;
  document.getElementById("assignDirectLinkLabel").textContent = `🔗 Link giao bài riêng cho: ${targetName}`;
  document.getElementById("assignDirectLinkInput").value = getTargetLink(exam.id, targetKey);
  document.getElementById("copyLinkToast").classList.add("hidden");
}

function renderAssignScheduleSummary(exam) {
  const box = document.getElementById("assignScheduleSummary");
  const targets = [
    ...classes.map(c => ({ key: c.id, label: `Lớp ${c.name}` })),
    { key: "free", label: "Thi tự do" }
  ];

  const rows = targets.map(t => {
    const sc = exam.classSchedules?.[t.key];
    const hasCustom = Boolean(sc && (sc.startTime || sc.endTime));
    const timeText = hasCustom
      ? `${sc.startTime ? formatDateTime(sc.startTime) : "Mở ngay"} → ${sc.endTime ? formatDateTime(sc.endTime) : "Không giới hạn"}`
      : "Mở tự do (gửi link là vào làm ngay)";
    const status = (sc && sc.enabled === false) ? `<span class="badge badge-red">Tạm khóa</span>` : `<span class="badge badge-green">Đang mở</span>`;
    return `
      <div style="display:flex; justify-content:space-between; align-items:center; padding:0.45rem 0.6rem; border-bottom:1px solid var(--border); font-size:0.85rem; gap:0.5rem; flex-wrap:wrap;">
        <div><strong>${escapeHtml(t.label)}</strong> ${status}<div class="muted" style="font-size:0.8rem;">${timeText}</div></div>
        <div style="display:flex; gap:0.35rem; flex-wrap:wrap;">
          <button type="button" class="btn btn-ghost btn-sm" style="border:1px solid #cbd5e1;" onclick="editAssignTargetTime('${t.key}')">✏️ Sửa giờ</button>
          ${hasCustom ? `<button type="button" class="btn btn-ghost btn-sm" style="color:#dc2626;" onclick="clearAssignTargetTime('${t.key}')">🗑️ Xóa giờ</button>` : ""}
          <button type="button" class="btn btn-outline btn-sm" onclick="copyTextDirect('${getTargetLink(exam.id, t.key)}')">📋 Copy link</button>
        </div>
      </div>
    `;
  }).join("");

  box.innerHTML = `
    <div style="font-weight:600; font-size:0.88rem; margin-bottom:0.35rem;">📅 Bảng link & lịch riêng từng lớp (sửa giờ không đổi link):</div>
    <div style="border:1px solid var(--border); border-radius:8px; max-height:210px; overflow-y:auto;">${rows}</div>
  `;
}

function editAssignTargetTime(targetKey) {
  const sel = document.getElementById("assignTargetSelect");
  if (!sel) return;
  sel.value = targetKey;
  onAssignTargetChange();
  document.getElementById("assignExamStartTime")?.focus();
}

async function clearAssignTargetTime(targetKey) {
  const exam = exams.find(e => e.id === assigningExamId);
  if (!exam) return;
  exam.classSchedules = exam.classSchedules || {};
  exam.classSchedules[targetKey] = {
    startTime: "",
    endTime: "",
    enabled: true
  };
  await fetch("/api/exams", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(exam)
  });
  await loadData();
  if (document.getElementById("assignTargetSelect").value === targetKey) {
    onAssignTargetChange();
  }
  renderAssignScheduleSummary(exam);
  const toast = document.getElementById("copyLinkToast");
  toast.textContent = "✅ Đã xóa giờ riêng (chuyển về Mở tự do) — Link cũ vẫn giữ nguyên!";
  toast.classList.remove("hidden");
}

async function addLiveExtraMinutes(mins) {
  const exam = exams.find(e => e.id === assigningExamId);
  if (!exam) return;
  exam.extraMinutes = Number(exam.extraMinutes || 0) + mins;
  await fetch("/api/exams", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(exam)
  });
  await loadData();
  document.getElementById("assignExtraMinutesStatus").textContent = `Đã cộng thêm: +${exam.extraMinutes} phút`;
  const toast = document.getElementById("copyLinkToast");
  toast.textContent = `✅ Đã cộng thêm +${mins} phút cho học sinh đang làm bài!`;
  toast.classList.remove("hidden");
}

async function copyTextDirect(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch (e) {}
  document.getElementById("copyLinkToast").classList.remove("hidden");
}

async function copyLinkById(inputId) {
  const inp = document.getElementById(inputId);
  inp.select();
  try {
    await navigator.clipboard.writeText(inp.value);
  } catch (e) {
    document.execCommand("copy");
  }
  document.getElementById("copyLinkToast").classList.remove("hidden");
}

async function saveAssignModal() {
  const exam = exams.find(e => e.id === assigningExamId);
  if (!exam) return;

  const targetKey = document.getElementById("assignTargetSelect").value;
  exam.classSchedules = exam.classSchedules || {};
  exam.classSchedules[targetKey] = {
    startTime: document.getElementById("assignExamStartTime").value || "",
    endTime: document.getElementById("assignExamEndTime").value || "",
    enabled: document.getElementById("assignTargetEnabled").checked
  };
  exam.isOpen = document.getElementById("assignExamIsOpen").checked;

  // Keep assignedClassIds in sync for enabled classes
  if (targetKey !== "free") {
    const curSet = new Set(exam.assignedClassIds || classes.map(c => c.id));
    if (exam.classSchedules[targetKey].enabled) curSet.add(targetKey);
    else curSet.delete(targetKey);
    exam.assignedClassIds = Array.from(curSet);
  }

  await fetch("/api/exams", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(exam)
  });

  await loadData();
  renderTeacherExams();
  renderAssignScheduleSummary(exam);
  document.getElementById("copyLinkToast").textContent = "✅ Đã lưu lịch giao đề!";
  document.getElementById("copyLinkToast").classList.remove("hidden");
}

// -------------------- EXAM EDITOR --------------------
function openExamEditor(examId = null) {
  editingExamId = examId;
  if (examId) {
    const exam = exams.find(e => e.id === examId);
    document.getElementById("examEditorTitle").textContent = "⚙️ Cài đặt nâng cao & Soạn đề";
    document.getElementById("editExamTitle").value = exam.title;
    document.getElementById("editExamSubject").value = exam.subject;
    document.getElementById("editExamCode").value = exam.code;
    document.getElementById("editExamDuration").value = exam.durationMinutes;
    document.getElementById("editExamMaxWarnings").value = exam.antiCheat?.maxWarnings ?? 0;
    document.getElementById("editExamMaxAttempts").value = String(exam.maxAttempts ?? 1);
    document.getElementById("editExamAutoSubmit").checked = exam.antiCheat?.autoSubmitOnLeave ?? true;
    document.getElementById("editExamAutoSubmitTimeout").checked = exam.autoSubmitOnTimeout !== false;
    document.getElementById("editExamFullscreen").checked = exam.antiCheat?.requireFullscreen ?? true;
    document.getElementById("editExamNoCopy").checked = exam.antiCheat?.disableCopyPaste ?? true;
    document.getElementById("editExamIsOpen").checked = exam.isOpen;
    document.getElementById("editExamShuffleQuestions").checked = Boolean(exam.shuffleQuestions);
    document.getElementById("editExamShuffleOptions").checked = Boolean(exam.shuffleOptions);
    document.getElementById("editExamAllowViewScore").checked = exam.allowViewScore !== false;
    document.getElementById("editExamAllowReviewPaper").checked = Boolean(exam.allowReviewPaper);
    editorQuestions = JSON.parse(JSON.stringify(exam.questions));
  } else {
    document.getElementById("examEditorTitle").textContent = "Tạo đề thi mới";
    document.getElementById("editExamTitle").value = "";
    document.getElementById("editExamSubject").value = "";
    document.getElementById("editExamCode").value = "DE-" + Math.floor(100 + Math.random() * 900);
    document.getElementById("editExamDuration").value = 15;
    document.getElementById("editExamMaxWarnings").value = 2;
    document.getElementById("editExamMaxAttempts").value = "1";
    document.getElementById("editExamAutoSubmit").checked = true;
    document.getElementById("editExamAutoSubmitTimeout").checked = true;
    document.getElementById("editExamFullscreen").checked = true;
    document.getElementById("editExamNoCopy").checked = true;
    document.getElementById("editExamIsOpen").checked = true;
    document.getElementById("editExamShuffleQuestions").checked = false;
    document.getElementById("editExamShuffleOptions").checked = false;
    document.getElementById("editExamAllowViewScore").checked = true;
    document.getElementById("editExamAllowReviewPaper").checked = false;
    editorQuestions = [];
    addQuestionToEditor("mcq");
  }
  document.getElementById("importExamStatus").classList.add("hidden");
  document.getElementById("importExamFileInput").value = "";
  renderEditorQuestions();
  openModal("examEditorModal");
}

async function handleImportExamFile(input) {
  const file = input.files?.[0];
  if (!file) return;
  const statusEl = document.getElementById("importExamStatus");
  statusEl.textContent = "⏳ Đang đọc và phân tích đề thi...";
  statusEl.classList.remove("hidden");

  try {
    const base64 = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const res = String(reader.result || "");
        resolve(res.split(",")[1] || "");
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });

    const resp = await fetch("/api/parse-exam", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filename: file.name, contentBase64: base64 })
    });
    const data = await resp.json();
    if (!resp.ok || data.error) {
      throw new Error(data.error || "Không thể đọc file");
    }

    if (!Array.isArray(data.questions) || data.questions.length === 0) {
      statusEl.style.color = "#dc2626";
      statusEl.textContent = "⚠️ Không tìm thấy câu hỏi nào trong file. Hãy kiểm tra lại định dạng (Câu 1:, A., B., C., D.).";
      return;
    }

    editorQuestions = data.questions;
    if (!document.getElementById("editExamTitle").value.trim()) {
      document.getElementById("editExamTitle").value = file.name.replace(/\.(docx|xlsx)$/i, "");
    }

    scaleQuestionsTo10(true);

    const mcqCount = editorQuestions.filter(q => q.type === "mcq").length;
    const essayCount = editorQuestions.filter(q => q.type === "essay").length;
    statusEl.style.color = "#15803d";
    statusEl.textContent = `✅ Đã nhận diện ${editorQuestions.length} câu (${mcqCount} Trắc nghiệm + ${essayCount} Tự luận) và tự chia điểm thang 10!`;
  } catch (err) {
    statusEl.style.color = "#dc2626";
    statusEl.textContent = "❌ Lỗi: " + err.message;
  }
}

function scaleQuestionsTo10(silent = false) {
  if (editorQuestions.length === 0) return;
  const ratio = document.getElementById("scaleRatioSelect")?.value || "auto";
  const mcqs = editorQuestions.filter(q => q.type === "mcq");
  const essays = editorQuestions.filter(q => q.type === "essay");

  const round2 = (n) => Math.round(n * 100) / 100;

  if (ratio === "auto" || mcqs.length === 0 || essays.length === 0) {
    const perQ = round2(10 / editorQuestions.length);
    let sum = 0;
    editorQuestions.forEach((q, idx) => {
      if (idx === editorQuestions.length - 1) {
        q.points = round2(10 - sum);
      } else {
        q.points = perQ;
        sum = round2(sum + perQ);
      }
    });
  } else {
    const [mcqPct, essayPct] = ratio.split("-").map(Number);
    const mcqTarget = round2((10 * mcqPct) / 100);
    const essayTarget = round2(10 - mcqTarget);

    let mSum = 0;
    mcqs.forEach((q, idx) => {
      if (idx === mcqs.length - 1) {
        q.points = round2(mcqTarget - mSum);
      } else {
        const p = round2(mcqTarget / mcqs.length);
        q.points = p;
        mSum = round2(mSum + p);
      }
    });

    let eSum = 0;
    essays.forEach((q, idx) => {
      if (idx === essays.length - 1) {
        q.points = round2(essayTarget - eSum);
      } else {
        const p = round2(essayTarget / essays.length);
        q.points = p;
        eSum = round2(eSum + p);
      }
    });
  }

  if (!silent) {
    renderEditorQuestions();
  } else {
    renderEditorQuestions();
  }
}

function updateEditorTotalPointsBadge() {
  const badge = document.getElementById("editorTotalPointsBadge");
  if (!badge) return;
  const total = Math.round(editorQuestions.reduce((s, q) => s + Number(q.points || 0), 0) * 100) / 100;
  badge.textContent = `Tổng: ${total} điểm`;
  badge.className = `badge ${Math.abs(total - 10) < 0.01 ? "badge-green" : "badge-amber"}`;
}

function openExamEditor_unused() {}

function addQuestionToEditor(type) {
  const id = "q-" + Date.now() + "-" + Math.random().toString(36).slice(2, 5);
  if (type === "mcq") {
    editorQuestions.push({ id, type: "mcq", points: 1, text: "", options: ["", "", "", ""], correctIndex: 0 });
  } else if (type === "speaking") {
    editorQuestions.push({ id, type: "speaking", points: 5, text: "", rubric: "Phát âm, độ trôi chảy, từ vựng và ngữ pháp." });
  } else {
    editorQuestions.push({ id, type: "essay", points: 2, text: "", rubric: "" });
  }
  renderEditorQuestions();
}

function removeEditorQuestion(idx) {
  editorQuestions.splice(idx, 1);
  renderEditorQuestions();
}

function renderEditorQuestions() {
  const list = document.getElementById("editorQuestionsList");
  const letters = ["A", "B", "C", "D"];
  updateEditorTotalPointsBadge();
  list.innerHTML = editorQuestions.map((q, idx) => `
    <div class="editor-q-card">
      <div class="editor-q-head">
        <strong>Câu ${idx + 1} — ${q.type === "mcq" ? "Trắc nghiệm" : (q.type === "speaking" ? "🎙️ Nói (Ghi âm)" : "Tự luận")}</strong>
        <div style="display:flex; gap:0.5rem; align-items:center;">
          <label style="font-size:0.85rem;">Điểm:
            <input type="number" step="0.05" min="0.05" value="${q.points}" style="width:75px; padding:0.25rem;"
              onchange="editorQuestions[${idx}].points = Number(this.value); updateEditorTotalPointsBadge();" />
          </label>
          <button type="button" class="btn btn-danger btn-sm" onclick="removeEditorQuestion(${idx})">Xóa</button>
        </div>
      </div>
      <div class="form-group">
        <textarea rows="2" placeholder="Nhập nội dung câu hỏi..."
          oninput="editorQuestions[${idx}].text = this.value">${escapeHtml(q.text)}</textarea>
      </div>
      ${q.type === "mcq" ? `
        <div class="form-row">
          ${q.options.map((opt, oIdx) => `
            <div class="form-group">
              <label>
                <input type="radio" name="correct-${q.id}" ${q.correctIndex === oIdx ? "checked" : ""}
                  onchange="editorQuestions[${idx}].correctIndex = ${oIdx}" /> Đáp án ${letters[oIdx]} (Đúng)
              </label>
              <input type="text" value="${escapeHtml(opt)}" placeholder="Phương án ${letters[oIdx]}"
                oninput="editorQuestions[${idx}].options[${oIdx}] = this.value" />
            </div>
          `).join("")}
        </div>
      ` : `
        <div class="form-group">
          <input type="text" value="${escapeHtml(q.rubric || "")}" placeholder="Gợi ý đáp án / Barem chấm điểm (không hiện cho HS)"
            oninput="editorQuestions[${idx}].rubric = this.value" />
        </div>
      `}
    </div>
  `).join("");
}

async function saveExamFromEditor() {
  const title = document.getElementById("editExamTitle").value.trim();
  const subject = document.getElementById("editExamSubject").value.trim() || "Tổng hợp";
  const code = document.getElementById("editExamCode").value.trim() || "DE01";
  const durationMinutes = Number(document.getElementById("editExamDuration").value) || 15;

  if (!title || editorQuestions.length === 0) {
    alert("Vui lòng nhập tên đề thi và ít nhất 1 câu hỏi!");
    return;
  }

  const existingExam = editingExamId ? exams.find(e => e.id === editingExamId) : null;
  const assignedClassIds = existingExam?.assignedClassIds || classes.map(c => c.id);

  const exam = {
    id: editingExamId || ("exam-" + Date.now()),
    code,
    title,
    subject,
    durationMinutes,
    isOpen: document.getElementById("editExamIsOpen").checked,
    maxAttempts: Number(document.getElementById("editExamMaxAttempts").value),
    autoSubmitOnTimeout: document.getElementById("editExamAutoSubmitTimeout").checked,
    startTime: existingExam?.startTime || "",
    endTime: existingExam?.endTime || "",
    shuffleQuestions: document.getElementById("editExamShuffleQuestions").checked,
    shuffleOptions: document.getElementById("editExamShuffleOptions").checked,
    allowViewScore: document.getElementById("editExamAllowViewScore").checked,
    allowReviewPaper: document.getElementById("editExamAllowReviewPaper").checked,
    assignedClassIds,
    classSchedules: existingExam?.classSchedules || {},
    antiCheat: {
      autoSubmitOnLeave: document.getElementById("editExamAutoSubmit").checked,
      requireFullscreen: document.getElementById("editExamFullscreen").checked,
      disableCopyPaste: document.getElementById("editExamNoCopy").checked,
      maxWarnings: Number(document.getElementById("editExamMaxWarnings").value)
    },
    questions: editorQuestions
  };

  await fetch("/api/exams", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(exam)
  });

  closeModal("examEditorModal");
  await loadData();
  renderTeacherExams();
  renderFilterExamSelect();
}

// -------------------- SUBMISSIONS & GRADING --------------------
function renderFilterClassSelect() {
  const sel = document.getElementById("filterClassSelect");
  sel.innerHTML = `<option value="all">Tất cả các lớp</option>` +
    classes.map(c => `<option value="${c.id}">Lớp ${escapeHtml(c.name)}</option>`).join("");
}

function renderFilterExamSelect() {
  const sel = document.getElementById("filterExamSelect");
  sel.innerHTML = `<option value="all">Tất cả đề thi</option>` +
    exams.map(e => `<option value="${e.id}">${escapeHtml(e.title)}</option>`).join("");
}

function renderSubmissionsTable() {
  const filterClassId = document.getElementById("filterClassSelect").value;
  const filterExamId = document.getElementById("filterExamSelect").value;
  const tbody = document.getElementById("submissionsTableBody");

  const filtered = submissions.filter(s => {
    const matchClass = filterClassId === "all" || s.classId === filterClassId || s.studentClass === classes.find(c => c.id === filterClassId)?.name;
    const matchExam = filterExamId === "all" || s.examId === filterExamId;
    return matchClass && matchExam;
  });

  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="9" style="text-align:center;" class="muted">Chưa có bài nộp nào.</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered.slice().reverse().map(sub => {
    const isCheated = sub.autoCollected && sub.submitReason.includes("Thu bài tự động");
    const statusBadge = isCheated
      ? `<span class="badge badge-red">${escapeHtml(sub.submitReason)}</span>`
      : `<span class="badge badge-green">${escapeHtml(sub.submitReason)}</span>`;
    const retakeBadge = sub.allowRetake ? ` <span class="badge badge-blue">Đã cho làm lại</span>` : "";
    const fmt = (n) => Math.round(Number(n || 0) * 100) / 100;
    const essayText = sub.essayMax === 0
      ? "—"
      : (sub.essayScore === null ? `<span class="badge badge-amber">Chờ chấm</span>` : `${fmt(sub.essayScore)} / ${fmt(sub.essayMax)}`);
    const totalText = `${fmt(sub.totalScore)} / ${fmt(sub.maxScore)}`;

    return `
      <tr>
        <td><strong>${escapeHtml(sub.studentName)}</strong></td>
        <td>${escapeHtml(sub.studentClass)}</td>
        <td>${escapeHtml(sub.examTitle)}</td>
        <td>${statusBadge}${retakeBadge}</td>
        <td>${fmt(sub.mcqScore)} / ${fmt(sub.mcqMax)}</td>
        <td>${essayText}</td>
        <td><strong>${totalText}</strong></td>
        <td>${formatDateTime(sub.submittedAt)}</td>
        <td style="display:flex; gap:0.35rem; flex-wrap:wrap;">
          <button class="btn btn-outline btn-sm" onclick="openGradeModal('${sub.id}')">Xem / Chấm</button>
          <button class="btn btn-primary btn-sm" onclick="releaseSubmissionToStudent('${sub.id}')">📬 Trả bài</button>
          ${!sub.allowRetake ? `<button class="btn btn-ghost btn-sm" style="border:1px solid #cbd5e1;" onclick="grantRetake('${sub.id}')">🔄 Cho làm lại</button>` : ""}
          <button class="btn btn-danger btn-sm" onclick="deleteSubmission('${sub.id}')">Xóa</button>
        </td>
      </tr>
    `;
  }).join("");
}

async function releaseSubmissionToStudent(subId) {
  const sub = submissions.find(s => s.id === subId);
  if (!sub) return;
  sub.releasedToStudent = true;
  await fetch("/api/submissions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(sub)
  });

  let baseOrigin = window.location.origin;
  try {
    const pubRes = await fetch("/api/public-url");
    const pubData = await pubRes.json();
    if (pubData?.url && pubData.url.startsWith("https://")) {
      baseOrigin = pubData.url.replace(/\/+$/, "");
    }
  } catch (e) {}

  const returnLink = `${baseOrigin}/?sub=${encodeURIComponent(sub.id)}`;
  try { await navigator.clipboard?.writeText(returnLink); } catch (e) {}
  renderSubmissionsTable();
  alert(`✅ Đã mở trả bài cho "${sub.studentName}"!\n\nLink xem bài đã chấm (đã copy sẵn):\n${returnLink}\n\n(Hoặc em ấy chỉ cần mở lại link bài thi cũ và chọn đúng tên mình là sẽ thấy nút "Xem bài đã chấm").`);
}

async function grantRetake(subId) {
  const sub = submissions.find(s => s.id === subId);
  if (!sub) return;
  if (!confirm(`Cho phép học sinh "${sub.studentName}" (Lớp ${sub.studentClass}) làm lại bài "${sub.examTitle}"?`)) return;

  sub.allowRetake = true;
  await fetch("/api/submissions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(sub)
  });
  renderSubmissionsTable();
}

function openGradeModal(subId) {
  gradingSubId = subId;
  const sub = submissions.find(s => s.id === subId);
  const exam = exams.find(e => e.id === sub.examId);
  if (!sub) return;

  const letters = ["A", "B", "C", "D"];
  const body = document.getElementById("gradeModalBody");

  let html = `
    <div style="margin-bottom:1rem;">
      <strong>Học sinh:</strong> ${escapeHtml(sub.studentName)} (${escapeHtml(sub.studentClass)}) |
      <strong>Trạng thái:</strong> ${escapeHtml(sub.submitReason)}
    </div>
  `;

  const questions = exam ? exam.questions : [];
  questions.forEach((q, idx) => {
    const ans = sub.answers?.[q.id];
    if (q.type === "speaking") {
      const audioData = session.audioAnswers?.[q.id] || "";
      const promptHtml = q.richPromptHtml
        ? `<div class="question-rich-prompt">${q.richPromptHtml}</div>`
        : `<div class="question-text">${escapeHtml(q.text)}</div>`;
      return groupBanner + `
        <div class="question-card" id="qcard-${q.id}" style="border-left-color:#7c3aed;">
          <div class="question-header">
            <span class="question-num">${q.customLabel ? escapeHtml(q.customLabel) : `Câu ${idx + 1} (Nói / Ghi âm - ${q.points} điểm)`}</span>
            <span class="badge" style="background:#ede9fe; color:#6d28d9;">🎙️ Nói (Ghi âm)</span>
          </div>
          ${promptHtml}
          <div style="background:#f8fafc; border:1.5px dashed #a78bfa; border-radius:10px; padding:1rem; margin-top:0.6rem;">
            <div style="display:flex; gap:0.6rem; flex-wrap:wrap; align-items:center;">
              <button type="button" class="btn btn-primary btn-sm" id="btnRecStart-${q.id}" onclick="startSpeakingRecord('${q.id}')">🎙️ ${audioData ? "Ghi âm lại" : "Bắt đầu ghi âm"}</button>
              <button type="button" class="btn btn-danger btn-sm hidden" id="btnRecStop-${q.id}" onclick="stopSpeakingRecord('${q.id}')">⏹️ Dừng ghi âm</button>
              <span id="recStatus-${q.id}" class="muted" style="font-weight:600;">${audioData ? "✅ Đã có bản ghi âm (nghe lại bên dưới)" : "Chưa ghi âm"}</span>
            </div>
            ${audioData ? `<audio controls src="${audioData}" style="width:100%; margin-top:0.75rem;"></audio>` : ""}
          </div>
        </div>
      `;
    } else if (q.type === "mcq") {
      const isRight = ans === q.correctIndex;
      html += `
        <div class="editor-q-card">
          <div><strong>Câu ${idx + 1} (Trắc nghiệm - ${q.points}đ):</strong> ${escapeHtml(q.text)}</div>
          <div style="margin-top:0.4rem;">
            Học sinh chọn: <strong>${ans !== undefined ? letters[ans] : "Không chọn"}</strong> |
            Đáp án đúng: <strong>${letters[q.correctIndex]}</strong> —
            <span class="badge ${isRight ? "badge-green" : "badge-red"}">${isRight ? "Đúng" : "Sai"}</span>
          </div>
        </div>
      `;
    } else if (q.type === "speaking") {
      const currentGrade = sub.essayGrades?.[q.id] ?? 0;
      const aiComment = sub.aiComments?.[q.id] || "";
      const audioUrl = sub.audioAnswers?.[q.id] || "";
      html += `
        <div class="editor-q-card" style="border-left:4px solid #7c3aed;">
          <div><strong>Câu ${idx + 1} (🎙️ Nói / Ghi âm - Tối đa ${q.points}đ):</strong> ${escapeHtml(q.text)}</div>
          ${q.rubric ? `<div class="muted" style="margin:0.3rem 0;">Barem: ${escapeHtml(q.rubric)}</div>` : ""}
          <div style="margin:0.5rem 0;">
            ${audioUrl ? `<audio controls src="${audioUrl}" style="width:100%;"></audio>` : `<em class='muted'>Học sinh chưa ghi âm</em>`}
          </div>
          ${aiComment ? `<div class="muted" style="color:#0369a1; margin:0.45rem 0;">🤖 <strong>Nhận xét & Gợi ý:</strong> ${escapeHtml(aiComment)}</div>` : ""}
          <div style="margin-top:0.5rem;">
            <label><strong>Chấm điểm câu này (0 - ${q.points}):</strong>
              <input type="number" class="essay-grade-input" data-qid="${q.id}" min="0" max="${q.points}" step="0.05" value="${currentGrade}"
                style="width:90px; padding:0.35rem; border:1px solid var(--border); border-radius:6px;" />
            </label>
          </div>
        </div>
      `;
    } else {
      const currentGrade = sub.essayGrades?.[q.id] ?? 0;
      const aiComment = sub.aiComments?.[q.id] || "";
      const corrections = sub.aiCorrections?.[q.id] || [];
      const img = sub.essayImages?.[q.id];
      html += `
        <div class="editor-q-card" style="border-left:4px solid var(--warning);">
          <div><strong>Câu ${idx + 1} (Tự luận - Tối đa ${q.points}đ):</strong> ${escapeHtml(q.text)}</div>
          ${q.rubric ? `<div class="muted" style="margin:0.3rem 0;">Barem: ${escapeHtml(q.rubric)}</div>` : ""}
          <div style="background:#fff; padding:0.75rem; border:1px solid var(--border); border-radius:8px; margin:0.5rem 0; white-space:pre-wrap; line-height:1.7;">
            ${ans ? renderAnnotatedEssayHtml(ans, corrections) : "<em class='muted'>Học sinh bỏ trống</em>"}
          </div>
          ${renderCorrectionsListHtml(corrections)}
          ${aiComment ? `<div class="muted" style="color:#0369a1; margin:0.45rem 0;">🤖 <strong>Nhận xét & Gợi ý:</strong> ${escapeHtml(aiComment)}</div>` : ""}
          ${img ? `<img src="${img}" class="essay-img-preview" alt="Bài làm ảnh" />` : ""}
          <div style="margin-top:0.5rem;">
            <label><strong>Chấm điểm câu này (0 - ${q.points}):</strong>
              <input type="number" class="essay-grade-input" data-qid="${q.id}" min="0" max="${q.points}" step="0.05" value="${currentGrade}"
                style="width:90px; padding:0.35rem; border:1px solid var(--border); border-radius:6px;" />
            </label>
          </div>
        </div>
      `;
    }
  });

  html += `
    <div class="form-group">
      <label>Nhận xét của giáo viên:</label>
      <textarea id="gradeTeacherFeedback" rows="2" placeholder="Nhập nhận xét...">${escapeHtml(sub.teacherFeedback || "")}</textarea>
    </div>
  `;

  body.innerHTML = html;
  openModal("gradeModal");
}

async function saveEssayGrades() {
  const sub = submissions.find(s => s.id === gradingSubId);
  if (!sub) return;

  const inputs = document.querySelectorAll(".essay-grade-input");
  let essayTotal = 0;
  sub.essayGrades = sub.essayGrades || {};

  inputs.forEach(inp => {
    const qId = inp.dataset.qid;
    const val = Number(inp.value) || 0;
    sub.essayGrades[qId] = val;
    essayTotal += val;
  });

  sub.essayScore = sub.essayMax === 0 ? 0 : essayTotal;
  sub.totalScore = sub.mcqScore + (sub.essayScore || 0);
  sub.teacherFeedback = document.getElementById("gradeTeacherFeedback").value.trim();

  await fetch("/api/submissions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(sub)
  });

  closeModal("gradeModal");
  renderSubmissionsTable();
}

async function deleteSubmission(subId) {
  if (!confirm("Xóa bài nộp này?")) return;
  await fetch(`/api/submissions?id=${encodeURIComponent(subId)}`, { method: "DELETE" });
  await loadData();
  renderSubmissionsTable();
}

async function deleteAllSubmissions() {
  if (!confirm("Bạn có chắc muốn xóa TẤT CẢ bài nộp trong danh sách không?")) return;
  await fetch(`/api/submissions?id=all`, { method: "DELETE" });
  await loadData();
  renderSubmissionsTable();
}

// -------------------- AI ESSAY GRADING & SETTINGS --------------------
async function openAiSettingsModal() {
  try {
    const res = await fetch("/api/settings");
    const data = await res.json();
    const badge = document.getElementById("aiKeyStatusBadge");
    if (data.hasGeminiKey) {
      badge.innerHTML = "✅ <strong>Đã cấu hình Gemini API Key:</strong> Hệ thống đang chấm tự luận bằng <strong>Gemini 2.5 Flash</strong>.";
      badge.style.background = "#f0fdf4";
      badge.style.borderColor = "#86efac";
      document.getElementById("aiGeminiKeyInput").value = "__KEEP__";
    } else {
      badge.innerHTML = "ℹ️ <strong>Chưa có Gemini API Key:</strong> Hiện đang dùng bộ chấm cục bộ sơ bộ. Dán Gemini API Key miễn phí từ <em>aistudio.google.com</em> để AI chấm ngữ nghĩa & ngữ pháp chính xác.";
      badge.style.background = "#fff7ed";
      badge.style.borderColor = "#fed7aa";
      document.getElementById("aiGeminiKeyInput").value = "";
    }
    document.getElementById("aiAutoGradeOnSubmit").checked = data.aiAutoGradeOnSubmit !== false;
  } catch (e) {}
  openModal("aiSettingsModal");
}

async function saveAiSettings() {
  const keyVal = document.getElementById("aiGeminiKeyInput").value.trim();
  const autoOnSubmit = document.getElementById("aiAutoGradeOnSubmit").checked;
  await fetch("/api/settings", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      geminiApiKey: keyVal,
      aiAutoGradeOnSubmit: autoOnSubmit
    })
  });
  closeModal("aiSettingsModal");
  alert("Đã lưu cài đặt AI chấm bài!");
}

async function aiGradeCurrentSubmission() {
  if (!gradingSubId) return;
  const btn = document.getElementById("btnAiGradeSingle");
  const origText = btn.textContent;
  btn.disabled = true;
  btn.textContent = "⏳ AI đang chấm...";
  try {
    const res = await fetch("/api/ai-grade", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ submissionId: gradingSubId })
    });
    const updated = await res.json();
    if (!res.ok || updated.error) throw new Error(updated.error || "Lỗi chấm AI");
    await loadData();
    openGradeModal(gradingSubId);
    renderSubmissionsTable();
  } catch (err) {
    alert("Lỗi chấm AI: " + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = origText;
  }
}

async function aiGradeAllPending() {
  const pending = submissions.filter(s => s.essayMax > 0 && s.essayScore === null);
  if (pending.length === 0) {
    alert("Không có bài tự luận nào đang chờ chấm!");
    return;
  }
  const btn = document.getElementById("btnAiGradeAll");
  const origText = btn.textContent;
  btn.disabled = true;
  try {
    for (let i = 0; i < pending.length; i++) {
      btn.textContent = `⏳ Đang chấm ${i + 1}/${pending.length}...`;
      await fetch("/api/ai-grade", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ submissionId: pending[i].id })
      });
    }
    await loadData();
    renderSubmissionsTable();
    alert(`Đã chấm AI xong ${pending.length} bài!`);
  } catch (err) {
    alert("Lỗi khi chấm hàng loạt: " + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = origText;
  }
}

async function exportSubmissionsCSV() {
  await loadData();
  const clsSel = document.getElementById("exportClassSelect");
  const exSel = document.getElementById("exportExamSelect");

  clsSel.innerHTML = `<option value="all">Tất cả các lớp</option>` +
    classes.map(c => `<option value="${c.id}">Lớp ${escapeHtml(c.name)}</option>`).join("") +
    `<option value="free">Thi tự do</option>`;

  exSel.innerHTML = `<option value="all">Tất cả đề thi</option>` +
    exams.map(e => `<option value="${e.id}">${escapeHtml(e.title)}</option>`).join("");

  const curFilterClass = document.getElementById("filterClassSelect")?.value;
  const curFilterExam = document.getElementById("filterExamSelect")?.value;
  if (curFilterClass) clsSel.value = curFilterClass;
  if (curFilterExam) exSel.value = curFilterExam;

  openModal("exportCsvModal");
}

async function syncToDesktopExcel() {
  const classId = document.getElementById("exportClassSelect").value;
  const examId = document.getElementById("exportExamSelect").value;
  const selectedCls = classes.find(c => c.id === classId);
  if (!selectedCls) {
    alert("Vui lòng chọn 1 lớp cụ thể (10A3, 10A7, 10A8, 12A2, 12A4) để nhập thẳng vào file Excel trên Desktop!");
    return;
  }
  const selectedExam = exams.find(e => e.id === examId);
  const defaultTitle = selectedExam ? selectedExam.title : "Điểm kiểm tra";
  const colTitle = prompt(`Nhập tên cột điểm sẽ ghi vào file ĐIỂM HỌC KÌ 2.xlsx của lớp ${selectedCls.name}:`, defaultTitle);
  if (!colTitle || !colTitle.trim()) return;

  try {
    const res = await fetch("/api/sync-to-excel", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        className: selectedCls.name,
        examId,
        colTitle: colTitle.trim()
      })
    });
    const data = await res.json();
    if (!res.ok || data.error) throw new Error(data.error || "Lỗi ghi Excel");
    alert(`✅ Đã nhập xong ${data.filled} / ${data.totalStudents} học sinh lớp ${selectedCls.name} vào cột ${data.col} của file:\n${data.path}`);
    closeModal("exportCsvModal");
  } catch (err) {
    alert("❌ Lỗi: " + err.message);
  }
}

function confirmExportCSV() {
  const classId = document.getElementById("exportClassSelect").value;
  const examId = document.getElementById("exportExamSelect").value;
  const selectedCls = classes.find(c => c.id === classId);

  // Round to 1 decimal place (standard Vietnamese gradebook scale)
  const round1 = (n) => Math.round(Number(n || 0) * 10) / 10;

  let headers = [];
  let rows = [];

  if (selectedCls) {
    // Export strictly in the exact class roster order from the Desktop Excel file
    headers = ["STT", "Họ và tên", "Điểm"];
    rows = (selectedCls.students || []).map((st, idx) => {
      const stuSubs = submissions.filter(s => {
        const matchStudent = s.studentId === st.id || (s.studentName === st.name && s.studentClass === selectedCls.name);
        const matchExam = examId === "all" || s.examId === examId;
        return matchStudent && matchExam;
      });
      let bestScore = "";
      if (stuSubs.length > 0) {
        const maxVal = Math.max(...stuSubs.map(s => Number(s.totalScore || 0)));
        bestScore = round1(maxVal);
      }
      return [idx + 1, st.name, bestScore];
    });
  } else {
    // Fallback for "Tất cả các lớp" or "Thi tự do": deduplicate by student+class taking highest score
    const filtered = submissions.filter(s => {
      const matchClass = classId === "all"
        || (classId === "free" && (s.classId === "free" || s.studentClass === "Tự do"));
      const matchExam = examId === "all" || s.examId === examId;
      return matchClass && matchExam;
    });

    if (filtered.length === 0) {
      alert("Lớp / đề bạn chọn hiện chưa có bài nộp nào để xuất!");
      return;
    }

    const bestMap = new Map();
    filtered.forEach(s => {
      const key = `${s.studentClass}||${s.studentName}`;
      const cur = Number(s.totalScore || 0);
      if (!bestMap.has(key) || cur > bestMap.get(key).score) {
        bestMap.set(key, { name: s.studentName, cls: s.studentClass, score: cur });
      }
    });

    headers = ["STT", "Họ và tên", "Lớp", "Điểm"];
    rows = Array.from(bestMap.values()).map((item, idx) => [
      idx + 1,
      item.name,
      item.cls,
      round1(item.score)
    ]);
  }

  const csvContent = "\uFEFF" + [headers, ...rows]
    .map(r => r.map(v => `"${String(v ?? "").replace(/"/g, '""')}"`).join(","))
    .join("\n");

  const classLabel = classId === "all" ? "TatCaLop" : (classId === "free" ? "TuDo" : (selectedCls?.name || classId));
  const safeLabel = classLabel.replace(/[^a-zA-Z0-9_\-À-ỹ]/g, "_");

  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `KetQua_${safeLabel}_${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
  closeModal("exportCsvModal");
}

// -------------------- HELPERS --------------------
function renderAnnotatedEssayHtml(ansText, corrections) {
  let html = escapeHtml(ansText);
  if (!Array.isArray(corrections) || corrections.length === 0) return html;

  corrections.forEach(c => {
    const wrong = String(c?.wrong || "").trim();
    const fix = String(c?.fix || "").trim();
    const reason = String(c?.reason || "").trim();
    if (!wrong) return;
    const escapedWrong = escapeHtml(wrong);
    if (html.includes(escapedWrong)) {
      const badge = fix ? `<span class="writing-fix-badge">→ ${escapeHtml(fix)}</span>` : "";
      const replacement = `<span class="writing-error-mark" title="${escapeHtml(reason)}">${escapedWrong}</span>${badge}`;
      html = html.replace(escapedWrong, replacement);
    }
  });
  return html;
}

function renderCorrectionsListHtml(corrections) {
  if (!Array.isArray(corrections) || corrections.length === 0) return "";
  const items = corrections.map(c => `
    <li>
      <span style="color:#b91c1c; text-decoration:underline wavy #dc2626;">${escapeHtml(c.wrong || "")}</span>
      → <strong style="color:#15803d;">${escapeHtml(c.fix || "")}</strong>
      ${c.reason ? `<span class="muted">(${escapeHtml(c.reason)})</span>` : ""}
    </li>
  `).join("");
  return `<div class="writing-corrections-list"><strong>📝 Chi tiết lỗi sai & Gợi ý sửa:</strong><ul>${items}</ul></div>`;
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatDateTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  return d.toLocaleString("vi-VN");
}
