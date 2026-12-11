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

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

// ---------- أدوات ----------
const $ = (s) => document.querySelector(s);
const esc = (s = '') => String(s).replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const STATUS = {
  todo:        { label: 'لم تبدأ',          cls: 's-todo' },
  in_progress: { label: 'قيد العمل',        cls: 's-progress' },
  submitted:   { label: 'بانتظار المراجعة', cls: 's-submitted' },
  returned:    { label: 'مُرجعة للتعديل',   cls: 's-returned' },
  approved:    { label: 'منجزة',            cls: 's-approved' },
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
  toast._t = setTimeout(() => (t.hidden = true), 4000);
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
const nameOf = (uid) => users.find((u) => u.uid === uid)?.name;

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

// هل سُلّمت في الوقت؟ (للمهام المسلّمة أو المنجزة فقط)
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
    if (dueInfo(t).late) return 0;
    if (t.status === 'returned') return 1;
    if (t.status === 'submitted') return 2;
    if (t.status === 'approved') return 4;
    return 3;
  };
  return [...list].sort((a, b) =>
    rank(a) - rank(b) || (a.dueDate?.seconds ?? 0) - (b.dueDate?.seconds ?? 0));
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
          role: 'leader', createdAt: serverTimestamp()
        });
        snap = await getDoc(ref);
      } else {
        toast('حسابك مو مسجل في الفريق، كلم القائد', true);
        await signOut(auth);
        return;
      }
    }
    me = { uid: user.uid, ...snap.data() };
    // تحديث اسم القائد إذا تغيّر في الإعدادات
    if (isLeader() && LEADER_NAME && me.name !== LEADER_NAME) {
      await updateDoc(ref, { name: LEADER_NAME });
      me.name = LEADER_NAME;
    }
    $('#who').textContent = `${me.name} · ${isLeader() ? 'القائد' : 'عضو'}`;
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

  $('#filter-status').innerHTML = `<option value="all">كل الحالات</option>` +
    Object.entries(STATUS).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('') +
    `<option value="late">متأخرة (لم تُسلّم)</option>` +
    `<option value="delivered-late">سُلّمت متأخرة</option>`;
  $('#filter-status').value = filters.status;

  unsubs.push(onSnapshot(collection(db, 'users'), (s) => {
    users = s.docs.map((d) => ({ uid: d.id, ...d.data() }))
      .sort((a, b) => (a.role === 'leader' ? -1 : b.role === 'leader' ? 1 : a.name.localeCompare(b.name, 'ar')));
    renderPeopleOptions();
    render();
  }, onErr));

  unsubs.push(onSnapshot(collection(db, 'tasks'), (s) => {
    tasks = s.docs.map((d) => ({ id: d.id, ...d.data() }));
    render();
  }, onErr));
}

function renderPeopleOptions() {
  const label = (u) => esc(u.name) + (u.uid === me.uid ? ' (أنا)' : '');
  const opts = users.map((u) => `<option value="${u.uid}">${label(u)}</option>`).join('');

  if (isLeader()) {
    const cur = $('#assignee-select').value;
    $('#assignee-select').innerHTML = `<option value="" disabled ${cur ? '' : 'selected'}>اختر شخص</option>${opts}`;
    if (cur) $('#assignee-select').value = cur;
  }

  $('#filter-member').innerHTML =
    `<option value="all">كل الفريق</option><option value="mine">مهامي</option>${opts}`;
  $('#filter-member').value = filters.member === 'all' || filters.member === 'mine' || users.some((u) => u.uid === filters.member)
    ? filters.member : 'all';
}

function render() {
  if (!me) return;

  // ----- الإحصائيات -----
  const late = tasks.filter((t) => dueInfo(t).late).length;
  const cnt = (s) => tasks.filter((t) => t.status === s).length;
  const deliveredLate = tasks.filter((t) => timeliness(t)?.onTime === false).length;
  const box = (n, label, cls = '') => `<div class="stat ${cls}"><b>${n}</b><span>${label}</span></div>`;
  $('#stats').innerHTML =
    box(tasks.length, 'كل المهام')
    + box(tasks.filter((t) => OPEN.includes(t.status)).length, 'مفتوحة')
    + box(cnt('submitted'), 'بانتظار المراجعة', 'st-submitted')
    + box(cnt('approved'), 'منجزة', 'st-approved')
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
    return `<li class="${u.uid === me.uid ? 'is-me' : ''}">
      <div class="member-top">
        <strong>${esc(u.name)}</strong>
        <span class="muted small">${u.role === 'leader' ? 'القائد' : 'عضو'}</span>
      </div>
      <div class="bar"><span style="width:${pct}%"></span></div>
      <div class="member-stats small">
        <span>${done}/${mine.length} منجزة</span>
        <span>${delivered.length ? `${onTime}/${delivered.length} في الوقت` : 'لا تسليمات'}</span>
        ${overdue ? `<span class="late-txt">${overdue} متأخرة</span>` : ''}
      </div>
    </li>`;
  }).join('') : `<li class="muted">ما فيه أحد للحين</li>`;

  // ----- المهام -----
  let list = tasks;
  if (filters.member === 'mine') list = list.filter((t) => t.assigneeUid === me.uid);
  else if (filters.member !== 'all') list = list.filter((t) => t.assigneeUid === filters.member);

  if (filters.status === 'late') list = list.filter((t) => dueInfo(t).late);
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
      leaderNote: '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    form.reset();
    renderPeopleOptions();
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
  // تطبيق ثانوي عشان إنشاء الحساب ما يسجّل خروج القائد
  const sec = initializeApp(firebaseConfig, 'secondary-' + Date.now());
  const secAuth = getAuth(sec);
  try {
    const cred = await createUserWithEmailAndPassword(secAuth, email, password);
    await setDoc(doc(db, 'users', cred.user.uid), {
      name, email, role: 'member', createdAt: serverTimestamp()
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
        <button class="btn primary small" data-action="${isLeader() ? 'complete' : 'submit'}" data-id="${t.id}">
          ${isLeader() ? 'تم الإنجاز' : 'تسليم'}
        </button>
      </div>`;
  }
  if (isLeader() && t.status === 'submitted' && !mine) {
    actions += `
      <div class="submit-box">
        <textarea placeholder="ملاحظة للعضو (مطلوبة عند الإرجاع)" data-lnote="${t.id}" rows="2"></textarea>
        <div class="btn-row">
          <button class="btn approve small" data-action="approve" data-id="${t.id}">اعتماد</button>
          <button class="btn warn small" data-action="return" data-id="${t.id}">إرجاع للتعديل</button>
        </div>
      </div>`;
  }
  if (isLeader()) {
    actions += `<button class="btn ghost small danger-txt" data-action="delete" data-id="${t.id}">حذف</button>`;
  }

  return `
    <article class="task ${d.late ? 'is-late' : ''} ${mine ? 'is-mine' : ''}">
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
      ${t.submissionNote ? `<div class="note"><b>ملاحظة التسليم:</b> ${linkify(t.submissionNote)}</div>` : ''}
      ${t.leaderNote ? `<div class="note ${t.status === 'returned' ? 'note-warn' : ''}"><b>ملاحظة القائد:</b> ${linkify(t.leaderNote)}</div>` : ''}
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
  const id = btn.dataset.id;
  const ref = doc(db, 'tasks', id);
  const noteOf = (attr) => document.querySelector(`[${attr}="${id}"]`)?.value.trim() || '';
  btn.disabled = true;
  try {
    switch (btn.dataset.action) {
      case 'start':
        await updateDoc(ref, { status: 'in_progress', updatedAt: serverTimestamp() });
        break;
      case 'submit':
        await updateDoc(ref, {
          status: 'submitted', submissionNote: noteOf('data-note'),
          submittedAt: serverTimestamp(), updatedAt: serverTimestamp()
        });
        toast('تم التسليم، بانتظار مراجعة القائد');
        break;
      case 'complete': // القائد ينجز مهمته مباشرة
        await updateDoc(ref, {
          status: 'approved', submissionNote: noteOf('data-note'),
          submittedAt: serverTimestamp(), updatedAt: serverTimestamp()
        });
        toast('تم إنجاز المهمة');
        break;
      case 'approve':
        await updateDoc(ref, { status: 'approved', leaderNote: noteOf('data-lnote'), updatedAt: serverTimestamp() });
        toast('تم اعتماد المهمة');
        break;
      case 'return': {
        const note = noteOf('data-lnote');
        if (!note) { toast('اكتب ملاحظة توضح وش المطلوب تعديله', true); break; }
        await updateDoc(ref, { status: 'returned', leaderNote: note, updatedAt: serverTimestamp() });
        toast('رجعت المهمة للعضو');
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
