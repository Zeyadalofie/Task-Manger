import { firebaseConfig, LEADER_EMAIL, TEAM_NAME } from './firebase-config.js';
import { initializeApp, deleteApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut,
  createUserWithEmailAndPassword, sendPasswordResetEmail
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import {
  getFirestore, doc, getDoc, setDoc, addDoc, updateDoc, deleteDoc,
  collection, query, where, onSnapshot, serverTimestamp, Timestamp
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';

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
  approved:    { label: 'معتمدة',           cls: 's-approved' },
};

let me = null;
let members = [];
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
  toast('خطأ: ' + (e.code === 'permission-denied' ? 'ما عندك صلاحية' : e.message), true);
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

function fmtDate(d) {
  return d.toLocaleString('ar-u-ca-gregory-nu-latn', {
    weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit'
  });
}

function dueInfo(t) {
  const due = t.dueDate?.toDate?.();
  if (!due) return { text: '', late: false, date: '' };
  const diff = due.getTime() - Date.now();
  const finished = t.status === 'approved' || t.status === 'submitted';
  const late = diff < 0 && !finished;
  const abs = Math.abs(diff);
  const days = Math.floor(abs / 864e5);
  const hours = Math.floor((abs % 864e5) / 36e5);
  const span = days ? `${days} يوم${hours ? ` و ${hours} ساعة` : ''}` : `${hours || 1} ساعة`;
  let text;
  if (t.status === 'approved') text = 'مكتملة ✓';
  else if (t.status === 'submitted') text = 'تم التسليم';
  else if (diff < 0) text = `متأخرة ${span}`;
  else text = `باقي ${span}`;
  return { text, late, soon: !late && !finished && diff < 864e5, date: fmtDate(due) };
}

function sortTasks(list) {
  const rank = (t) => {
    const d = dueInfo(t);
    if (d.late) return 0;
    if (t.status === 'returned') return 1;
    if (t.status === 'submitted') return 2;
    if (t.status === 'approved') return 4;
    return 3;
  };
  return [...list].sort((a, b) =>
    rank(a) - rank(b) || (a.dueDate?.seconds ?? 0) - (b.dueDate?.seconds ?? 0));
}

function statsHtml(list) {
  const late = list.filter((t) => dueInfo(t).late).length;
  const cnt = (s) => list.filter((t) => t.status === s).length;
  const box = (n, label, cls = '') => `<div class="stat ${cls}"><b>${n}</b><span>${label}</span></div>`;
  return box(list.length, 'كل المهام')
    + box(cnt('in_progress') + cnt('todo') + cnt('returned'), 'مفتوحة')
    + box(cnt('submitted'), 'بانتظار المراجعة', 'st-submitted')
    + box(cnt('approved'), 'معتمدة', 'st-approved')
    + box(late, 'متأخرة', late ? 'st-late' : '');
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
    if (!snap.exists()) {
      if (user.email.toLowerCase() === LEADER_EMAIL.toLowerCase()) {
        await setDoc(ref, {
          name: user.email.split('@')[0], email: user.email,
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
    $('#who').textContent = `${me.name} · ${me.role === 'leader' ? 'القائد' : 'عضو'}`;
    showView('app-view');
    me.role === 'leader' ? startLeader() : startMember();
  } catch (err) {
    onErr(err);
    showView('login-view');
  }
});

// ---------- القائد ----------
function startLeader() {
  $('#leader-view').hidden = false;
  $('#member-view').hidden = true;

  $('#filter-status').innerHTML = `<option value="all">كل الحالات</option>` +
    Object.entries(STATUS).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('') +
    `<option value="late">المتأخرة فقط</option>`;

  unsubs.push(onSnapshot(query(collection(db, 'users'), where('role', '==', 'member')), (s) => {
    members = s.docs.map((d) => ({ uid: d.id, ...d.data() }))
      .sort((a, b) => a.name.localeCompare(b.name, 'ar'));
    renderMemberOptions();
    renderLeader();
  }, onErr));

  unsubs.push(onSnapshot(collection(db, 'tasks'), (s) => {
    tasks = s.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderLeader();
  }, onErr));
}

function renderMemberOptions() {
  const opts = members.map((m) => `<option value="${m.uid}">${esc(m.name)}</option>`).join('');
  $('#assignee-select').innerHTML = members.length
    ? `<option value="" disabled selected>اختر عضو</option>${opts}`
    : `<option value="" disabled selected>أضف أعضاء أول</option>`;
  const cur = filters.member;
  $('#filter-member').innerHTML = `<option value="all">كل الأعضاء</option>${opts}`;
  $('#filter-member').value = members.some((m) => m.uid === cur) ? cur : 'all';
}

function renderLeader() {
  $('#stats').innerHTML = statsHtml(tasks);

  $('#members-list').innerHTML = members.length ? members.map((m) => {
    const mine = tasks.filter((t) => t.assigneeUid === m.uid);
    const done = mine.filter((t) => t.status === 'approved').length;
    const late = mine.filter((t) => dueInfo(t).late).length;
    const pct = mine.length ? Math.round((done / mine.length) * 100) : 0;
    return `<li>
      <div class="member-top">
        <strong>${esc(m.name)}</strong>
        <span class="muted small">${done}/${mine.length} معتمدة${late ? ` · <span class="late-txt">${late} متأخرة</span>` : ''}</span>
      </div>
      <div class="bar"><span style="width:${pct}%"></span></div>
    </li>`;
  }).join('') : `<li class="muted">ما فيه أعضاء للحين</li>`;

  let list = tasks;
  if (filters.member !== 'all') list = list.filter((t) => t.assigneeUid === filters.member);
  if (filters.status === 'late') list = list.filter((t) => dueInfo(t).late);
  else if (filters.status !== 'all') list = list.filter((t) => t.status === filters.status);

  $('#leader-tasks').innerHTML = list.length
    ? sortTasks(list).map((t) => taskCard(t, 'leader')).join('')
    : `<p class="empty">ما فيه مهام هنا</p>`;
}

$('#filter-member').addEventListener('change', (e) => { filters.member = e.target.value; renderLeader(); });
$('#filter-status').addEventListener('change', (e) => { filters.status = e.target.value; renderLeader(); });

$('#task-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target;
  const f = new FormData(form);
  const member = members.find((m) => m.uid === f.get('assignee'));
  if (!member) return toast('اختر عضو', true);
  const due = new Date(f.get('due'));
  if (isNaN(due)) return toast('حدد موعد التسليم', true);
  try {
    await addDoc(collection(db, 'tasks'), {
      title: f.get('title').trim(),
      description: f.get('description').trim(),
      assigneeUid: member.uid,
      assigneeName: member.name,
      dueDate: Timestamp.fromDate(due),
      status: 'todo',
      submissionNote: '',
      leaderNote: '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    form.reset();
    renderMemberOptions();
    toast(`انضافت المهمة لـ ${member.name}`);
  } catch (err) { onErr(err); }
});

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

// ---------- العضو ----------
function startMember() {
  $('#leader-view').hidden = true;
  $('#member-view').hidden = false;
  const q = query(collection(db, 'tasks'), where('assigneeUid', '==', me.uid));
  unsubs.push(onSnapshot(q, (s) => {
    tasks = s.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderMember();
  }, onErr));
}

function renderMember() {
  $('#member-stats').innerHTML = statsHtml(tasks);
  $('#member-tasks').innerHTML = tasks.length
    ? sortTasks(tasks).map((t) => taskCard(t, 'member')).join('')
    : `<p class="empty">ما عندك مهام حالياً 🎉</p>`;
}

// ---------- بطاقة المهمة ----------
function taskCard(t, mode) {
  const st = STATUS[t.status] || STATUS.todo;
  const d = dueInfo(t);
  const dueCls = d.late ? 'due late' : d.soon ? 'due soon' : 'due';

  let actions = '';
  if (mode === 'member') {
    if (t.status === 'todo' || t.status === 'returned') {
      actions += `<button class="btn small" data-action="start" data-id="${t.id}">بدأت فيها</button>`;
    }
    if (['todo', 'in_progress', 'returned'].includes(t.status)) {
      actions += `
        <div class="submit-box">
          <textarea placeholder="ملاحظة أو رابط التسليم (اختياري)" data-note="${t.id}" rows="2">${esc(t.submissionNote || '')}</textarea>
          <button class="btn primary small" data-action="submit" data-id="${t.id}">تسليم</button>
        </div>`;
    }
  } else {
    if (t.status === 'submitted') {
      actions += `
        <div class="submit-box">
          <textarea placeholder="ملاحظة للعضو (مطلوبة عند الإرجاع)" data-lnote="${t.id}" rows="2"></textarea>
          <div class="btn-row">
            <button class="btn approve small" data-action="approve" data-id="${t.id}">اعتماد</button>
            <button class="btn warn small" data-action="return" data-id="${t.id}">إرجاع للتعديل</button>
          </div>
        </div>`;
    }
    actions += `<button class="btn ghost small danger-txt" data-action="delete" data-id="${t.id}">حذف</button>`;
  }

  return `
    <article class="task ${d.late ? 'is-late' : ''}">
      <div class="task-head">
        <h3>${esc(t.title)}</h3>
        <span class="badge ${st.cls}">${st.label}</span>
      </div>
      ${t.description ? `<p class="desc">${esc(t.description)}</p>` : ''}
      <div class="meta">
        ${mode === 'leader' ? `<span>👤 ${esc(t.assigneeName)}</span>` : ''}
        <span>📅 ${d.date}</span>
        <span class="${dueCls}">${d.text}</span>
      </div>
      ${t.submissionNote && mode === 'leader' ? `<div class="note"><b>ملاحظة التسليم:</b> ${linkify(t.submissionNote)}</div>` : ''}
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
  btn.disabled = true;
  try {
    switch (btn.dataset.action) {
      case 'start':
        await updateDoc(ref, { status: 'in_progress', updatedAt: serverTimestamp() });
        break;
      case 'submit': {
        const note = document.querySelector(`[data-note="${id}"]`)?.value.trim() || '';
        await updateDoc(ref, {
          status: 'submitted', submissionNote: note,
          submittedAt: serverTimestamp(), updatedAt: serverTimestamp()
        });
        toast('تم التسليم، بانتظار مراجعة القائد');
        break;
      }
      case 'approve': {
        const note = document.querySelector(`[data-lnote="${id}"]`)?.value.trim() || '';
        await updateDoc(ref, { status: 'approved', leaderNote: note, updatedAt: serverTimestamp() });
        toast('تم اعتماد المهمة');
        break;
      }
      case 'return': {
        const note = document.querySelector(`[data-lnote="${id}"]`)?.value.trim() || '';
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
setInterval(() => {
  if (!me) return;
  me.role === 'leader' ? renderLeader() : renderMember();
}, 60000);
