// firebase.js — single place that talks to the Firebase SDK.
//
// 1. Create a Firebase project at https://console.firebase.google.com
// 2. Enable "Realtime Database" (NOT Firestore) and "Authentication" -> Sign-in method -> Anonymous.
// 3. Copy your web app config into firebaseConfig below.
// 4. Deploy the rules in firebase-rules.json to your Realtime Database (Console -> Realtime Database -> Rules).
//
// This file intentionally contains ALL Firebase SDK imports so the rest of the app
// never talks to Firebase directly — it only calls functions exported from game.js.

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getDatabase, ref, set, get, update, onValue, off, onDisconnect,
  serverTimestamp, runTransaction, remove
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import {
  getAuth, signInAnonymously, onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";

const firebaseConfig = {
  apiKey: "AIzaSyBYe05TmBzh1-f3arisvhpSk5fG9xY8_4A",
  authDomain: "velvettrim-6da3a.firebaseapp.com",
  databaseURL: "https://velvettrim-6da3a-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "velvettrim-6da3a",
  storageBucket: "velvettrim-6da3a.firebasestorage.app",
  messagingSenderId: "357069133185",
  appId: "1:357069133185:web:ed0068ef6454cc43744480",
};

export const app = initializeApp(firebaseConfig);
export const db = getDatabase(app);
export const auth = getAuth(app);

export {
  ref, set, get, update, onValue, off, onDisconnect,
  serverTimestamp, runTransaction, remove,
  signInAnonymously, onAuthStateChanged
};
