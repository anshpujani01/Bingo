import {
  db,
  ref,
  push,
  set,
  onValue,
  serverTimestamp
} from "./firebase.js";

let stopChatListener = null;

export function sendChatMessage(roomCode, uid, name, text) {
  text = String(text || "").trim();

  if (!text) {
    return Promise.reject(new Error("Message is empty."));
  }

  if (text.length > 200) {
    return Promise.reject(
      new Error("Message is too long.")
    );
  }

  const messageRef = push(
    ref(db, `rooms/${roomCode}/chat`)
  );

  return set(messageRef, {
    uid,
    name: String(name || "Player").slice(0, 20),
    text,
    timestamp: serverTimestamp()
  });
}

export function listenToChat(roomCode, callback) {
  if (stopChatListener) {
    stopChatListener();
    stopChatListener = null;
  }

  const chatRef = ref(
    db,
    `rooms/${roomCode}/chat`
  );

  stopChatListener = onValue(chatRef, snapshot => {
    const messages = [];

    if (snapshot.exists()) {
      const data = snapshot.val();

      Object.entries(data).forEach(([id, message]) => {
        if (!message) return;

        messages.push({
          id,
          ...message
        });
      });
    }

    messages.sort(
      (a, b) =>
        Number(a.timestamp || 0) -
        Number(b.timestamp || 0)
    );

    callback(messages);
  });

  return stopChatListener;
}

export function stopChat() {
  if (stopChatListener) {
    stopChatListener();
    stopChatListener = null;
  }
}