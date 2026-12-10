// انسخ إعدادات مشروعك من Firebase Console → Project settings → Your apps → Web app
// ملاحظة: هذي القيم عادي تكون ظاهرة في الموقع، الحماية الفعلية في firestore.rules
// Import the functions you need from the SDKs you need
const firebaseConfig = {
  apiKey: "AIzaSyBuIhmJ9H6nxpOk7oFcmD0e-rbZHw604xk",
  authDomain: "task-maneger-24a10.firebaseapp.com",
  projectId: "task-maneger-24a10",
  storageBucket: "task-maneger-24a10.firebasestorage.app",
  messagingSenderId: "1048768642515",
  appId: "1:1048768642515:web:4e49a993925ed580924326",
  measurementId: "G-6T0C2FYEQW"
};


// إيميل القائد (أنت) — لازم يطابق الإيميل المكتوب في firestore.rules
export const LEADER_EMAIL = "Zeyad3537@gmail.com";

// اسم الفريق يظهر في أعلى الصفحة
export const TEAM_NAME = "CapStone Team";
