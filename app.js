import * as cfg from './firebase-config.js';
import { initializeApp, deleteApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut,
  createUserWithEmailAndPassword, sendPasswordResetEmail
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import {
  getFirestore, doc, getDoc, setDoc, addDoc, updateDoc, deleteDoc,
  collection, onSnapshot, serverTimestamp, Timestamp
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';

const { firebaseConfig, LEADER_EMAIL } = cfg;
const TEAM_NAME = cfg.TEAM_NAME || 'مدير المهام';
const LEADER_NAME = cfg.LEADER_NAME || '';
const EMAILJS = cfg.EMAILJS || {};
const SITE_URL = cfg.SITE_URL || location.href.split('#')[0];

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

// ---------- أدوات ----------
const $ = (s) => document.querySelector(s);
const esc = (s = '') => String(s).replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// المراحل: لم تبدأ ← قيد العمل ← تحت التدقيق ← معتمدة (أو مُرجعة ← من جديد)
const STATUS = {
  todo:        { label: 'لم تبدأ',        cls: 's-todo' },
  in_progress: { label: 'قيد العمل',      cls: 's-progress' },
  submitted:   { label: 'تحت التدقيق',    cls: 's-submitted' },
  returned:    { label: 'مُرجعة للتعديل', cls: 's-returned' },
  approved:    { label: 'معتمدة',         cls: 's-approved' },
};
const OPEN = ['todo', 'in_progress', 'returned'];
const DONE = ['submitted', 'approved'];

let me = null;
let users = [];
let tasks = [];
let unsubs = [];
const filters = { member: 'all', status: 'all' };

document.querySelectorAll('.team-name').forEach((el) => (el.textContent = TEAM_NAME));

function toast(msg, isError = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast' + (isError ? ' error' : '');
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (t.hidden = true), 4500);
}

function showView(id) {
  $('#loading').hidden = true;
  $('#login-view').hidden = id !== 'login-view';
  $('#app-view').hidden = id !== 'app-view';
}

function onErr(e) {
  console.error(e);
  toast('خطأ: ' + (e.code === 'permission-denied' ? 'ما عندك صلاحية (شيك Firestore Rules)' : e.message), true);
}

function authMsg(e) {
  const m = {
    'auth/invalid-credential': 'الإيميل أو كلمة المرور غلط',
    'auth/wrong-password': 'كلمة المرور غلط',
    'auth/user-not-found': 'ما فيه حساب بهذا الإيميل',
    'auth/email-already-in-use': 'هذا الإيميل مسجل من قبل',
    'auth/weak-password': 'كلمة المرور ضعيفة (6 أحرف على الأقل)',
    'auth/invalid-email': 'الإيميل غير صحيح',
    'auth/too-many-requests': 'محاولات كثيرة، جرب بعد شوي',
  };
  return m[e.code] || e.message;
}

const isLeader = () => me?.role === 'leader';
const isReviewer = () => me?.reviewer === true;
const nameOf = (uid) => users.find((u) => u.uid === uid)?.name;

// يقدر يدقق: القائد على أي مهمة، والمدقق على مهام غيره
const canReview = (t) => t.status === 'submitted'
  && (isLeader() || (isReviewer() && t.assigneeUid !== me.uid));

function fmtDate(d) {
  return d.toLocaleString('ar-u-ca-gregory-nu-latn', {
    weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit'
  });
}

function span(ms) {
  const abs = Math.abs(ms);
  const days = Math.floor(abs / 864e5);
  const hours = Math.floor((abs % 864e5) / 36e5);
  if (days) return `${days} يوم${hours ? ` و ${hours} ساعة` : ''}`;
  if (hours) return `${hours} ساعة`;
  return `${Math.max(1, Math.round(abs / 6e4))} دقيقة`;
}

// هل سُلّمت في الوقت؟ (للمهام المسلّمة أو المعتمدة فقط)
function timeliness(t) {
  if (!DONE.includes(t.status)) return null;
  const due = t.dueDate?.toDate?.();
  const sub = t.submittedAt?.toDate?.() || t.updatedAt?.toDate?.() || new Date();
  if (!due) return null;
  const diff = sub.getTime() - due.getTime();
  return diff <= 0
    ? { onTime: true, text: 'سُلّمت في الوقت ✓' }
    : { onTime: false, text: `سُلّمت متأخرة ${span(diff)}` };
}

function dueInfo(t) {
  const due = t.dueDate?.toDate?.();
  if (!due) return { text: '', cls: 'due', late: false, date: '' };
  const tl = timeliness(t);
  if (tl) return { text: tl.text, cls: tl.onTime ? 'due ok' : 'due late', late: false, date: fmtDate(due) };
  const diff = due.getTime() - Date.now();
  if (diff < 0) return { text: `متأخرة ${span(diff)}`, cls: 'due late', late: true, date: fmtDate(due) };
  return { text: `باقي ${span(diff)}`, cls: diff < 864e5 ? 'due soon' : 'due', late: false, date: fmtDate(due) };
}

function sortTasks(list) {
  const rank = (t) => {
    if (canReview(t)) return 0;
    if (dueInfo(t).late) return 1;
    if (t.status === 'returned') return 2;
    if (t.status === 'submitted') return 3;
    if (t.status === 'approved') return 5;
    return 4;
  };
  return [...list].sort((a, b) =>
    rank(a) - rank(b) || (a.dueDate?.seconds ?? 0) - (b.dueDate?.seconds ?? 0));
}

// لصيغة datetime-local
function toLocalInput(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

// ---------- إشعار المدققين بالإيميل (EmailJS) ----------
let emailjsLib = null;
async function notifyReviewers(task, submitterUid) {
  if (!EMAILJS.publicKey || !EMAILJS.serviceId || !EMAILJS.templateId) return;
  const reviewers = users.filter((u) =>
    u.email && (u.reviewer === true) && (u.uid !== submitterUid || u.role === 'leader'));
  if (!reviewers.length) return;
  try {
    emailjsLib ||= (await import('https://cdn.jsdelivr.net/npm/@emailjs/browser@4/+esm')).default;
    const due = task.dueDate?.toDate?.();
    await Promise.all(reviewers.map((r) => emailjsLib.send(EMAILJS.serviceId, EMAILJS.templateId, {
      to_email: r.email,
      to_name: r.name,
      task_title: task.title,
      assignee_name: nameOf(submitterUid) || task.assigneeName || '',
      due_date: due ? fmtDate(due) : '',
      site_url: SITE_URL,
    }, { publicKey: EMAILJS.publicKey })));
  } catch (err) {
    console.error('EmailJS', err);
    toast('انسلّمت المهمة، لكن ما قدرنا نرسل إيميل للمدققين', true);
  }
}

// ---------- تسجيل الدخول ----------
$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  try {
    await signInWithEmailAndPassword(auth, f.get('email').trim(), f.get('password'));
  } catch (err) { toast(authMsg(err), true); }
});

$('#reset-btn').addEventListener('click', async () => {
  const email = $('#login-form').elements.email.value.trim();
  if (!email) return toast('اكتب إيميلك أول', true);
  try {
    await sendPasswordResetEmail(auth, email);
    toast('أرسلنا رابط تغيير كلمة المرور لإيميلك (شيك الـ Spam)');
  } catch (err) { toast(authMsg(err), true); }
});

$('#logout-btn').addEventListener('click', () => signOut(auth));

onAuthStateChanged(auth, async (user) => {
  unsubs.forEach((u) => u());
  unsubs = [];
  if (!user) { me = null; showView('login-view'); return; }

  try {
    const ref = doc(db, 'users', user.uid);
    let snap = await getDoc(ref);
    const isLeaderEmail = user.email.toLowerCase() === LEADER_EMAIL.toLowerCase();
    if (!snap.exists()) {
      if (isLeaderEmail) {
        await setDoc(ref, {
          name: LEADER_NAME || user.email.split('@')[0], email: user.email,
          role: 'leader', reviewer: true, createdAt: serverTimestamp()
        });
        snap = await getDoc(ref);
      } else {
        toast('حسابك مو مسجل في الفريق، كلم القائد', true);
        await signOut(auth);
        return;
      }
    }
    me = { uid: user.uid, ...snap.data() };
    if (isLeader() && LEADER_NAME && me.name !== LEADER_NAME) {
      await updateDoc(ref, { name: LEADER_NAME });
      me.name = LEADER_NAME;
    }
    showView('app-view');
    start();
  } catch (err) {
    onErr(err);
    showView('login-view');
  }
});

// ---------- البداية ----------
function start() {
  $('#leader-panel').hidden = !isLeader();

  unsubs.push(onSnapshot(collection(db, 'users'), (s) => {
    users = s.docs.map((d) => ({ uid: d.id, ...d.data() }))
      .sort((a, b) => (a.role === 'leader' ? -1 : b.role === 'leader' ? 1 : a.name.localeCompare(b.name, 'ar')));
    const fresh = users.find((u) => u.uid === me.uid);
    if (fresh) me = { ...me, ...fresh }; // تتحدث صلاحية التدقيق فوراً
    renderHeader();
    renderOptions();
    render();
  }, onErr));

  unsubs.push(onSnapshot(collection(db, 'tasks'), (s) => {
    tasks = s.docs.map((d) => ({ id: d.id, ...d.data() }));
    render();
  }, onErr));
}

function renderHeader() {
  const roles = [isLeader() ? 'القائد' : 'عضو'];
  if (isReviewer()) roles.push('مدقق');
  $('#who').textContent = `${me.name} · ${roles.join(' · ')}`;
}

function renderOptions() {
  const label = (u) => esc(u.name) + (u.uid === me.uid ? ' (أنا)' : '');
  const opts = users.map((u) => `<option value="${u.uid}">${label(u)}</option>`).join('');

  if (isLeader()) {
    const cur = $('#assignee-select').value;
    $('#assignee-select').innerHTML = `<option value="" disabled ${cur ? '' : 'selected'}>اختر شخص</option>${opts}`;
    if (cur) $('#assignee-select').value = cur;
  }

  $('#filter-member').innerHTML =
    `<option value="all">كل الفريق</option><option value="mine">مهامي</option>${opts}`;
  if (![...$('#filter-member').options].some((o) => o.value === filters.member)) filters.member = 'all';
  $('#filter-member').value = filters.member;

  $('#filter-status').innerHTML = `<option value="all">كل الحالات</option>` +
    (isLeader() || isReviewer() ? `<option value="to-review">بانتظار تدقيقي</option>` : '') +
    Object.entries(STATUS).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('') +
    `<option value="late">متأخرة (لم تُسلّم)</option>` +
    `<option value="delivered-late">سُلّمت متأخرة</option>`;
  if (![...$('#filter-status').options].some((o) => o.value === filters.status)) filters.status = 'all';
  $('#filter-status').value = filters.status;
}

function render() {
  if (!me) return;

  // ----- تنبيه المدقق -----
  const toReview = tasks.filter(canReview).length;
  $('#review-banner').hidden = !toReview;
  $('#review-banner').innerHTML = toReview
    ? `🔍 عندك <b>${toReview}</b> ${toReview === 1 ? 'مهمة تحتاج' : 'مهام تحتاج'} تدقيق
       <button class="btn small" data-action="show-review">اعرضها</button>`
    : '';

  // ----- الإحصائيات -----
  const late = tasks.filter((t) => dueInfo(t).late).length;
  const cnt = (s) => tasks.filter((t) => t.status === s).length;
  const deliveredLate = tasks.filter((t) => timeliness(t)?.onTime === false).length;
  const box = (n, label, cls = '') => `<div class="stat ${cls}"><b>${n}</b><span>${label}</span></div>`;
  $('#stats').innerHTML =
    box(tasks.length, 'كل المهام')
    + box(tasks.filter((t) => OPEN.includes(t.status)).length, 'مفتوحة')
    + box(cnt('submitted'), 'تحت التدقيق', 'st-submitted')
    + box(cnt('approved'), 'معتمدة', 'st-approved')
    + box(late, 'متأخرة', late ? 'st-late' : '')
    + box(deliveredLate, 'سُلّمت متأخرة', deliveredLate ? 'st-warn' : '');

  // ----- إنجاز كل شخص -----
  $('#members-list').innerHTML = users.length ? users.map((u) => {
    const mine = tasks.filter((t) => t.assigneeUid === u.uid);
    const done = mine.filter((t) => t.status === 'approved').length;
    const delivered = mine.filter((t) => DONE.includes(t.status));
    const onTime = delivered.filter((t) => timeliness(t)?.onTime).length;
    const overdue = mine.filter((t) => dueInfo(t).late).length;
    const pct = mine.length ? Math.round((done / mine.length) * 100) : 0;
    const toggle = isLeader()
      ? `<button class="link small" data-action="toggle-reviewer" data-uid="${u.uid}">
           ${u.reviewer ? 'سحب صلاحية التدقيق' : 'إعطاء صلاحية التدقيق'}
         </button>`
      : '';
    return `<li class="${u.uid === me.uid ? 'is-me' : ''}">
      <div class="member-top">
        <strong>${esc(u.name)}</strong>
        <span class="tags">
          ${u.reviewer ? '<span class="pill pill-rev">مدقق</span>' : ''}
          <span class="muted small">${u.role === 'leader' ? 'القائد' : 'عضو'}</span>
        </span>
      </div>
      <div class="bar"><span style="width:${pct}%"></span></div>
      <div class="member-stats small">
        <span>${done}/${mine.length} معتمدة</span>
        <span>${delivered.length ? `${onTime}/${delivered.length} في الوقت` : 'لا تسليمات'}</span>
        ${overdue ? `<span class="late-txt">${overdue} متأخرة</span>` : ''}
      </div>
      ${toggle}
    </li>`;
  }).join('') : `<li class="muted">ما فيه أحد للحين</li>`;

  // ----- المهام -----
  let list = tasks;
  if (filters.member === 'mine') list = list.filter((t) => t.assigneeUid === me.uid);
  else if (filters.member !== 'all') list = list.filter((t) => t.assigneeUid === filters.member);

  if (filters.status === 'to-review') list = list.filter(canReview);
  else if (filters.status === 'late') list = list.filter((t) => dueInfo(t).late);
  else if (filters.status === 'delivered-late') list = list.filter((t) => timeliness(t)?.onTime === false);
  else if (filters.status !== 'all') list = list.filter((t) => t.status === filters.status);

  $('#tasks').innerHTML = list.length
    ? sortTasks(list).map(taskCard).join('')
    : `<p class="empty">ما فيه مهام هنا</p>`;
}

$('#filter-member').addEventListener('change', (e) => { filters.member = e.target.value; render(); });
$('#filter-status').addEventListener('change', (e) => { filters.status = e.target.value; render(); });

// ---------- إنشاء مهمة (القائد) ----------
$('#task-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target;
  const f = new FormData(form);
  const person = users.find((u) => u.uid === f.get('assignee'));
  if (!person) return toast('اختر شخص', true);
  const due = new Date(f.get('due'));
  if (isNaN(due)) return toast('حدد موعد التسليم', true);
  try {
    await addDoc(collection(db, 'tasks'), {
      title: f.get('title').trim(),
      description: f.get('description').trim(),
      assigneeUid: person.uid,
      assigneeName: person.name,
      dueDate: Timestamp.fromDate(due),
      status: 'todo',
      submissionNote: '',
      reviewNote: '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    form.reset();
    renderOptions();
    toast(person.uid === me.uid ? 'انضافت المهمة لك' : `انضافت المهمة لـ ${person.name}`);
  } catch (err) { onErr(err); }
});

// ---------- إضافة عضو (القائد) ----------
$('#member-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target;
  const f = new FormData(form);
  const name = f.get('m_name').trim();
  const email = f.get('m_email').trim();
  const password = f.get('m_password');
  const reviewer = f.get('m_reviewer') === 'on';
  // تطبيق ثانوي عشان إنشاء الحساب ما يسجّل خروج القائد
  const sec = initializeApp(firebaseConfig, 'secondary-' + Date.now());
  const secAuth = getAuth(sec);
  try {
    const cred = await createUserWithEmailAndPassword(secAuth, email, password);
    await setDoc(doc(db, 'users', cred.user.uid), {
      name, email, role: 'member', reviewer, createdAt: serverTimestamp()
    });
    await signOut(secAuth);
    form.reset();
    toast(`تم إنشاء حساب ${name}. أرسل له الإيميل وكلمة المرور المؤقتة`);
  } catch (err) {
    toast(authMsg(err), true);
  } finally {
    deleteApp(sec).catch(() => {});
  }
});

// ---------- بطاقة المهمة ----------
function taskCard(t) {
  const st = STATUS[t.status] || STATUS.todo;
  const d = dueInfo(t);
  const mine = t.assigneeUid === me.uid;
  const who = nameOf(t.assigneeUid) || t.assigneeName || '؟';

  let actions = '';
  if (mine && (t.status === 'todo' || t.status === 'returned')) {
    actions += `<button class="btn small" data-action="start" data-id="${t.id}">بدأت فيها</button>`;
  }
  if (mine && OPEN.includes(t.status)) {
    actions += `
      <div class="submit-box">
        <textarea placeholder="ملاحظة أو رابط التسليم (اختياري)" data-note="${t.id}" rows="2">${esc(t.submissionNote || '')}</textarea>
        <button class="btn primary small" data-action="submit" data-id="${t.id}">تم الإنجاز، أرسلها للتدقيق</button>
      </div>`;
  }
  if (canReview(t)) {
    const people = users.map((u) =>
      `<option value="${u.uid}" ${u.uid === t.assigneeUid ? 'selected' : ''}>${esc(u.name)}${u.uid === t.assigneeUid ? ' (نفس الشخص)' : ''}</option>`
    ).join('');
    actions += `
      <div class="review-box">
        <p class="review-title">🔍 التدقيق</p>
        <textarea placeholder="ملاحظات التدقيق (مطلوبة عند الإرجاع)" data-rnote="${t.id}" rows="2"></textarea>
        <div class="row">
          <label class="small">عند الإرجاع، تروح لـ
            <select data-rto="${t.id}">${people}</select>
          </label>
          <label class="small">موعد جديد (اختياري)
            <input type="datetime-local" data-rdue="${t.id}" />
          </label>
        </div>
        <div class="btn-row">
          <button class="btn approve small" data-action="approve" data-id="${t.id}">اعتماد ✓</button>
          <button class="btn warn small" data-action="return" data-id="${t.id}">إرجاع مع الملاحظات</button>
        </div>
      </div>`;
  }
  if (isLeader()) {
    actions += `<button class="btn ghost small danger-txt" data-action="delete" data-id="${t.id}">حذف</button>`;
  }

  const reviewer = t.reviewedByName ? ` (${esc(t.reviewedByName)})` : '';
  const reassigned = t.previousAssigneeName && t.status === 'returned'
    ? `<div class="note note-info">انتقلت من ${esc(t.previousAssigneeName)} إلى ${esc(who)}</div>` : '';
  const reviewNote = t.reviewNote || t.leaderNote;

  return `
    <article class="task ${d.late ? 'is-late' : ''} ${mine ? 'is-mine' : ''} ${canReview(t) ? 'needs-review' : ''}">
      <div class="task-head">
        <h3>${esc(t.title)}</h3>
        <span class="badge ${st.cls}">${st.label}</span>
      </div>
      ${t.description ? `<p class="desc">${esc(t.description)}</p>` : ''}
      <div class="meta">
        <span class="${mine ? 'me-tag' : ''}">👤 ${esc(who)}${mine ? ' (أنا)' : ''}</span>
        <span>📅 ${d.date}</span>
        <span class="${d.cls}">${d.text}</span>
      </div>
      ${reassigned}
      ${t.submissionNote ? `<div class="note"><b>ملاحظة التسليم:</b> ${linkify(t.submissionNote)}</div>` : ''}
      ${reviewNote ? `<div class="note ${t.status === 'returned' ? 'note-warn' : ''}"><b>ملاحظات التدقيق${reviewer}:</b> ${linkify(reviewNote)}</div>` : ''}
      ${actions ? `<div class="actions">${actions}</div>` : ''}
    </article>`;
}

function linkify(text) {
  return esc(text).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');
}

// ---------- الأزرار ----------
document.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const action = btn.dataset.action;

  if (action === 'show-review') {
    filters.member = 'all';
    filters.status = 'to-review';
    renderOptions();
    render();
    $('#tasks').scrollIntoView({ behavior: 'smooth' });
    return;
  }

  if (action === 'toggle-reviewer') {
    const u = users.find((x) => x.uid === btn.dataset.uid);
    if (!u) return;
    btn.disabled = true;
    try {
      await updateDoc(doc(db, 'users', u.uid), { reviewer: !u.reviewer });
      toast(u.reviewer ? `انسحبت صلاحية التدقيق من ${u.name}` : `${u.name} صار مدقق`);
    } catch (err) { onErr(err); } finally { btn.disabled = false; }
    return;
  }

  const id = btn.dataset.id;
  const ref = doc(db, 'tasks', id);
  const t = tasks.find((x) => x.id === id);
  const val = (attr) => document.querySelector(`[${attr}="${id}"]`)?.value.trim() || '';
  btn.disabled = true;
  try {
    switch (action) {
      case 'start':
        await updateDoc(ref, { status: 'in_progress', updatedAt: serverTimestamp() });
        break;

      case 'submit':
        await updateDoc(ref, {
          status: 'submitted', submissionNote: val('data-note'),
          submittedAt: serverTimestamp(), updatedAt: serverTimestamp()
        });
        toast('انتقلت المهمة لمرحلة التدقيق');
        if (t) notifyReviewers(t, me.uid);
        break;

      case 'approve':
        await updateDoc(ref, {
          status: 'approved', reviewNote: val('data-rnote'),
          reviewedBy: me.uid, reviewedByName: me.name,
          reviewedAt: serverTimestamp(), updatedAt: serverTimestamp()
        });
        toast('تم اعتماد المهمة');
        break;

      case 'return': {
        const note = val('data-rnote');
        if (!note) { toast('اكتب ملاحظات التدقيق عشان يعرف وش يعدّل', true); break; }
        const toUid = val('data-rto') || t.assigneeUid;
        const person = users.find((u) => u.uid === toUid);
        const upd = {
          status: 'returned', reviewNote: note,
          reviewedBy: me.uid, reviewedByName: me.name,
          reviewedAt: serverTimestamp(), updatedAt: serverTimestamp()
        };
        if (person && person.uid !== t.assigneeUid) {
          upd.assigneeUid = person.uid;
          upd.assigneeName = person.name;
          upd.previousAssigneeName = nameOf(t.assigneeUid) || t.assigneeName || '';
        }
        const newDue = val('data-rdue');
        if (newDue) {
          const d = new Date(newDue);
          if (!isNaN(d)) upd.dueDate = Timestamp.fromDate(d);
        }
        await updateDoc(ref, upd);
        toast(upd.assigneeUid ? `رجعت المهمة لـ ${person.name} مع الملاحظات` : 'رجعت المهمة لنفس الشخص مع الملاحظات');
        break;
      }

      case 'delete':
        if (confirm('متأكد تبي تحذف المهمة؟ ما تقدر ترجعها.')) {
          await deleteDoc(ref);
          toast('انحذفت المهمة');
        }
        break;
    }
  } catch (err) {
    onErr(err);
  } finally {
    btn.disabled = false;
  }
});

// تحديث "باقي/متأخرة" كل دقيقة
setInterval(render, 60000);
