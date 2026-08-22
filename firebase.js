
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
  getDatabase, ref, push, set, get, update, onValue, off, onDisconnect,
  serverTimestamp, runTransaction, remove
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import {
  getAuth, signInAnonymously, onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";

const firebaseConfig = {
  apiKey: "AIzaSyByP3UjFIw5TACz0xIKdZjYpgK1cT00d3w",
  authDomain: "bingo-duel-0118.firebaseapp.com",
  databaseURL: "https://bingo-duel-0118-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "bingo-duel-0118",
  storageBucket: "bingo-duel-0118.firebasestorage.app",
  messagingSenderId: "82953327158",
  appId: "1:82953327158:web:ed679f4f8547ed26923e97",
};

export const app = initializeApp(firebaseConfig);
export const db = getDatabase(app);
export const auth = getAuth(app);

export {
  ref, push, set, get, update, onValue, off, onDisconnect,
  serverTimestamp, runTransaction, remove,
  signInAnonymously, onAuthStateChanged
};