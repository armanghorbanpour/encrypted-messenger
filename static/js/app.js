(() => {
"use strict";
const cfg = window.APP_CONFIG;
const $ = (s) => document.querySelector(s);
const state = { user: null, conversation: null, socket: null, notificationSocket: null, privateKey: null, publicKey: null, sharedKeys: new Map(), vaultModal: null, fingerprintModal: null, addContactModal: null, contacts: [], conversations: [] };
const DB_NAME = "encrypted-messenger-vault";
const STORE = "keys";

function csrf() {
  const match = document.cookie.match(/(?:^|; )csrftoken=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : cfg.csrfToken;
}
async function api(url, options={}) {
  const headers = {"Content-Type":"application/json", "X-CSRFToken":csrf(), ...(options.headers||{})};
  const response = await fetch(url, {...options, headers, credentials:"same-origin"});
  const data = response.status === 204 ? null : await response.json().catch(()=>({}));
  if (!response.ok) throw new Error(data.detail || "Request failed.");
  return data;
}
function openDB() {
  return new Promise((resolve,reject)=>{
    const req = indexedDB.open(DB_NAME,1);
    req.onupgradeneeded=()=>req.result.createObjectStore(STORE,{keyPath:"userId"});
    req.onsuccess=()=>resolve(req.result); req.onerror=()=>reject(req.error);
  });
}
async function dbGet(id) {
  const db=await openDB();
  return new Promise((resolve,reject)=>{const r=db.transaction(STORE).objectStore(STORE).get(id);r.onsuccess=()=>resolve(r.result||null);r.onerror=()=>reject(r.error);});
}
async function dbPut(value) {
  const db=await openDB();
  return new Promise((resolve,reject)=>{const r=db.transaction(STORE,"readwrite").objectStore(STORE).put(value);r.onsuccess=()=>resolve();r.onerror=()=>reject(r.error);});
}
const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (str) => Uint8Array.from(atob(str), c=>c.charCodeAt(0));
async function deriveVaultKey(pass, salt) {
  const material=await crypto.subtle.importKey("raw",enc.encode(pass),"PBKDF2",false,["deriveKey"]);
  return crypto.subtle.deriveKey({name:"PBKDF2",salt,iterations:310000,hash:"SHA-256"},material,{name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
}
async function fingerprintOf(spki) {
  const digest=await crypto.subtle.digest("SHA-256",unb64(spki));
  return [...new Uint8Array(digest)].map(x=>x.toString(16).padStart(2,"0")).join("").match(/.{1,4}/g).join(" ").toUpperCase();
}
async function createKeyPair(pass) {
  const pair=await crypto.subtle.generateKey({name:"ECDH",namedCurve:"P-256"},true,["deriveBits"]);
  const privateBytes=await crypto.subtle.exportKey("pkcs8",pair.privateKey);
  const publicBytes=await crypto.subtle.exportKey("spki",pair.publicKey);
  const salt=crypto.getRandomValues(new Uint8Array(16)), iv=crypto.getRandomValues(new Uint8Array(12));
  const vaultKey=await deriveVaultKey(pass,salt);
  const encrypted=await crypto.subtle.encrypt({name:"AES-GCM",iv},vaultKey,privateBytes);
  const publicKey=b64(publicBytes);
  const record={userId:cfg.currentUserId, publicKey, fingerprint:await fingerprintOf(publicKey), salt:b64(salt), iv:b64(iv), encryptedPrivateKey:b64(encrypted)};
  await dbPut(record);
  state.privateKey=pair.privateKey; state.publicKey=pair.publicKey;
  await api("/api/keys/me/",{method:"POST",body:JSON.stringify({public_key:publicKey,fingerprint:record.fingerprint})});
}
async function unlockKeys(pass) {
  const record=await dbGet(cfg.currentUserId);
  if (!record) { await createKeyPair(pass); return; }
  try {
    const key=await deriveVaultKey(pass,unb64(record.salt));
    const raw=await crypto.subtle.decrypt({name:"AES-GCM",iv:unb64(record.iv)},key,unb64(record.encryptedPrivateKey));
    state.privateKey=await crypto.subtle.importKey("pkcs8",raw,{name:"ECDH",namedCurve:"P-256"},false,["deriveBits"]);
    state.publicKey=await crypto.subtle.importKey("spki",unb64(record.publicKey),{name:"ECDH",namedCurve:"P-256"},true,[]);
    const serverKey=await api("/api/keys/me/");
    if(serverKey.public_key!==record.publicKey) throw new Error("Your local key does not match the public key registered on the server. Do not send messages until this is resolved.");
  } catch(e) { throw new Error(e.name==="OperationError"?"Incorrect vault passphrase.":e.message); }
}
async function sharedKeyFor(userId) {
  if(state.sharedKeys.has(userId)) return state.sharedKeys.get(userId);
  const remote=await api(`/api/keys/users/${userId}/`);
  const remoteKey=await crypto.subtle.importKey("spki",unb64(remote.public_key),{name:"ECDH",namedCurve:"P-256"},false,[]);
  const secret=await crypto.subtle.deriveBits({name:"ECDH",public:remoteKey},state.privateKey,256);
  const salt=crypto.getRandomValues(new Uint8Array(32));
  // Store the per-message salt in each message and derive a fresh AES key from the static ECDH secret.
  const material=await crypto.subtle.importKey("raw",secret,"HKDF",false,["deriveKey"]);
  const key=await crypto.subtle.deriveKey({name:"HKDF",hash:"SHA-256",salt,info:enc.encode("encrypted-messenger-message-v1")},material,{name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
  const value={material, remote};
  state.sharedKeys.set(userId,value);
  return value;
}
async function encryptMessage(text,userId) {
  const remote=await api(`/api/keys/users/${userId}/`);
  const remoteKey=await crypto.subtle.importKey("spki",unb64(remote.public_key),{name:"ECDH",namedCurve:"P-256"},false,[]);
  const secret=await crypto.subtle.deriveBits({name:"ECDH",public:remoteKey},state.privateKey,256);
  const salt=crypto.getRandomValues(new Uint8Array(32));
  const material=await crypto.subtle.importKey("raw",secret,"HKDF",false,["deriveKey"]);
  const key=await crypto.subtle.deriveKey({name:"HKDF",hash:"SHA-256",salt,info:enc.encode("encrypted-messenger-message-v1")},material,{name:"AES-GCM",length:256},false,["encrypt"]);
  const nonce=crypto.getRandomValues(new Uint8Array(12));
  const aad=enc.encode(`conversation:${state.conversation.id}`);
  const ciphertext=await crypto.subtle.encrypt({name:"AES-GCM",iv:nonce,additionalData:aad},key,enc.encode(text));
  return {ciphertext:b64(ciphertext),nonce:b64(nonce),salt:b64(salt),crypto_version:"ECDH-P256/HKDF-SHA256/AES-256-GCM-v1"};
}
async function decryptMessage(msg) {
  if(msg.crypto_version!=="ECDH-P256/HKDF-SHA256/AES-256-GCM-v1") return "[Unsupported encrypted message version]";
  const partnerId=msg.sender_id===cfg.currentUserId?state.conversation.partner.id:msg.sender_id;
  const remote=await api(`/api/keys/users/${partnerId}/`);
  const remoteKey=await crypto.subtle.importKey("spki",unb64(remote.public_key),{name:"ECDH",namedCurve:"P-256"},false,[]);
  const secret=await crypto.subtle.deriveBits({name:"ECDH",public:remoteKey},state.privateKey,256);
  const material=await crypto.subtle.importKey("raw",secret,"HKDF",false,["deriveKey"]);
  const key=await crypto.subtle.deriveKey({name:"HKDF",hash:"SHA-256",salt:unb64(msg.salt),info:enc.encode("encrypted-messenger-message-v1")},material,{name:"AES-GCM",length:256},false,["decrypt"]);
  const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv:unb64(msg.nonce),additionalData:enc.encode(`conversation:${msg.conversation_id}`)},key,unb64(msg.ciphertext));
  return dec.decode(plain);
}
function showVault() {
  state.vaultModal=new bootstrap.Modal($("#vault-modal"));
  const hasLocal = dbGet(cfg.currentUserId).then(r=>{
    $("#vault-title").textContent=r?"Unlock your encryption keys":"Create your encryption vault";
    $("#vault-description").textContent=r?"Enter your vault passphrase. It is used locally to decrypt your private key and is never sent to the server.":"Create a separate vault passphrase (at least 10 characters). It encrypts your private key locally and is never sent to the server.";
    $("#vault-submit").textContent=r?"Unlock vault":"Create vault";
    $("#vault-password").autocomplete=r?"current-password":"new-password";
  });
  hasLocal.then(()=>state.vaultModal.show());
}
function showError(el,msg){el.textContent=msg; }
async function initVault() {
  $("#vault-form").addEventListener("submit",async e=>{
    e.preventDefault(); showError($("#vault-error"),"");
    const pass=$("#vault-password").value;
    if(pass.length<10){showError($("#vault-error"),"Use at least 10 characters.");return;}
    $("#vault-submit").disabled=true;
    try { await unlockKeys(pass); state.vaultModal.hide(); await loadContacts(); connectNotifications(); }
    catch(err){showError($("#vault-error"),err.message);}
    finally{$("#vault-submit").disabled=false;}
  });
  showVault();
}
async function loadContacts() {
  const [contacts,conversations]=await Promise.all([api("/api/contacts/"),api("/api/conversations/")]);
  state.contacts=contacts; state.conversations=conversations;
  const list=$("#contact-list"); list.innerHTML="";
  const byPartner=new Map(conversations.map(c=>[c.partner?.id,c]));
  if(!contacts.length){list.innerHTML='<div class="empty-side">No contacts yet. Use “Add contact” to find someone by phone number or username.</div>';return;}
  contacts.forEach(user=>{
    const conv=byPartner.get(user.id);
    const row=document.createElement("div");row.className="contact-row";
    const button=document.createElement("button");button.className="contact-item";button.type="button";
    const avatar=document.createElement("span");avatar.className="avatar";avatar.textContent=(user.display_name||"?").slice(0,1).toUpperCase();
    const copy=document.createElement("span");copy.className="contact-copy";
    const name=document.createElement("strong");name.textContent=user.display_name;
    const sub=document.createElement("small");sub.textContent=(user.username?"@"+user.username:"Username not set")+" · "+user.phone_number;
    const key=document.createElement("span");key.className="key-state";key.textContent=user.has_public_key?"● Encryption ready":"○ Encryption not set up";
    copy.append(name,sub,key);button.append(avatar,copy);
    if(conv?.unread_count>0){
      const badge=document.createElement("span");badge.className="unread-badge";badge.textContent=conv.unread_count>99?"99+":String(conv.unread_count);badge.setAttribute("aria-label",`${conv.unread_count} unread messages`);button.append(badge);
    }
    if(state.conversation?.partner?.id===user.id)button.classList.add("active");
    button.addEventListener("click",()=>openConversation(user,conv));
    const remove=document.createElement("button");remove.className="remove-contact";remove.type="button";remove.title="Remove contact";remove.textContent="×";
    remove.addEventListener("click",async e=>{
      e.stopPropagation();
      if(!confirm(`Remove ${user.display_name} from your contacts? Existing messages will remain in the database.`))return;
      try{
        await api(`/api/contacts/${user.id}/`,{method:"DELETE"});
        if(state.conversation?.partner?.id===user.id){
          if(state.socket)state.socket.close();
          state.conversation=null;$("#conversation-panel").classList.add("d-none");$("#welcome-panel").classList.remove("d-none");
          document.querySelector(".app-shell").classList.remove("chat-open");
        }
        await loadContacts();
      }catch(err){alert(err.message);}
    });
    row.append(button,remove);list.append(row);
  });
}
async function loadBlockedUsers() {
  const list=$("#blocked-users-list");
  list.innerHTML='<div class="search-hint">Loading blocked users…</div>';
  try {
    const users=await api("/api/users/blocked/");
    list.innerHTML="";
    if(!users.length){list.innerHTML='<div class="search-hint">You have not blocked anyone.</div>';return;}
    users.forEach(user=>{
      const row=document.createElement("div");row.className="blocked-user-row";
      const info=document.createElement("div");info.className="blocked-user-info";
      const name=document.createElement("strong");name.textContent=user.display_name;
      const details=document.createElement("small");details.textContent=(user.username?"@"+user.username:"Username not set")+" · "+user.phone_number;
      info.append(name,details);
      const button=document.createElement("button");button.type="button";button.className="btn btn-sm btn-outline-success";button.textContent="Unblock";
      button.addEventListener("click",async()=>{
        if(!confirm(`Unblock ${user.display_name}?`))return;
        button.disabled=true;button.textContent="Unblocking…";
        try {
          await api(`/api/users/${user.id}/unblock/`,{method:"DELETE"});
          await loadBlockedUsers();
          await loadContacts();
        } catch(err) {
          alert(err.message);button.disabled=false;button.textContent="Unblock";
        }
      });
      row.append(info,button);list.append(row);
    });
  } catch(err) {
    list.innerHTML="";const message=document.createElement("div");message.className="search-hint";message.textContent=err.message;list.append(message);
  }
}

function connectNotifications() {
  if(state.notificationSocket && state.notificationSocket.readyState<=1)return;
  const scheme=location.protocol==="https:"?"wss":"ws";
  state.notificationSocket=new WebSocket(`${scheme}://${location.host}/ws/notifications/`);
  state.notificationSocket.onmessage=async event=>{
    const notice=JSON.parse(event.data);
    if(state.conversation && state.conversation.id===notice.conversation_id){
      try{await markConversationRead(state.conversation.id);}catch(e){}
    } else {
      try{await loadContacts();}catch(e){}
    }
  };
  state.notificationSocket.onclose=()=>{state.notificationSocket=null;};
}
async function markConversationRead(conversationId) {
  await api(`/api/conversations/${conversationId}/read/`,{method:"POST",body:"{}"});
  await loadContacts();
}
async function searchContacts(query) {
  const results=$("#contact-search-results");results.innerHTML='<div class="search-hint">Searching…</div>';
  try{
    const found=await api(`/api/contacts/search/?q=${encodeURIComponent(query)}`);
    results.innerHTML="";
    if(!found.length){results.innerHTML='<div class="search-hint">No matching account found.</div>';return;}
    found.forEach(user=>{
      const item=document.createElement("div");item.className="search-result";
      const info=document.createElement("div");info.className="search-result-info";
      const name=document.createElement("strong");name.textContent=user.display_name;
      const details=document.createElement("small");details.textContent=(user.username?"@"+user.username:"Username not set")+" · "+user.phone_number;
      info.append(name,details);
      const add=document.createElement("button");add.className="btn btn-sm btn-dark";add.type="button";
      add.textContent=user.is_contact?"Added":"Add contact";add.disabled=!!user.is_contact;
      add.addEventListener("click",async()=>{
        try{await api(`/api/contacts/${user.id}/`,{method:"POST",body:"{}"});add.textContent="Added";add.disabled=true;await loadContacts();}
        catch(err){alert(err.message);}
      });
      item.append(info,add);results.append(item);
    });
  }catch(err){results.innerHTML=`<div class="search-hint">${err.message}</div>`;}
}
async function openConversation(user,existing) {
  if(!user.has_public_key){alert("This user has not opened their encryption vault yet.");return;}
  let conv=existing;
  if(!conv) conv=await api("/api/conversations/",{method:"POST",body:JSON.stringify({user_id:user.id})});
  state.conversation={...conv,partner:user};
  $("#welcome-panel").classList.add("d-none");$("#conversation-panel").classList.remove("d-none");
  $("#chat-name").textContent=user.display_name;$("#chat-avatar").textContent=user.display_name.slice(0,1).toUpperCase();
  document.querySelector(".app-shell").classList.add("chat-open");
  $("#messages").innerHTML='<div class="date-divider">END-TO-END ENCRYPTED CONVERSATION</div>';
  if(state.socket)state.socket.close();
  await loadMessages();
  await markConversationRead(conv.id);
  connectSocket(conv.id);
  connectNotifications();
  $("#message-input").focus();
}
function renderMessage(msg,text) {
  const row=document.createElement("div");row.className="message-row"+(msg.sender_id===cfg.currentUserId?" mine":"");
  const bubble=document.createElement("div");bubble.className="bubble";bubble.textContent=text;
  const time=document.createElement("div");time.className="message-time";time.textContent=new Date(msg.created_at).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"});
  row.append(bubble,time);$("#messages").append(row);$("#messages").scrollTop=$("#messages").scrollHeight;
}
async function loadMessages() {
  const messages=await api(`/api/conversations/${state.conversation.id}/messages/`);
  for(const msg of messages){try{renderMessage(msg,await decryptMessage(msg));}catch(e){renderMessage(msg,"[Unable to decrypt this message]");}}
}
function connectSocket(id) {
  const scheme=location.protocol==="https:"?"wss":"ws";
  state.socket=new WebSocket(`${scheme}://${location.host}/ws/chat/${id}/`);
  state.socket.onmessage=async event=>{
    const msg=JSON.parse(event.data);
    if(msg.sender_id===cfg.currentUserId)return;
    try{renderMessage(msg,await decryptMessage(msg));}catch(e){renderMessage(msg,"[Unable to decrypt this message]");}
    if(state.conversation && state.conversation.id===id){markConversationRead(id).catch(()=>{});}
  };
  state.socket.onclose=()=>{};
}
$("#message-form").addEventListener("submit",async e=>{
  e.preventDefault();const input=$("#message-input"),text=input.value.trim();
  if(!text||!state.conversation)return;
  input.disabled=true;
  try {
    const encrypted=await encryptMessage(text,state.conversation.partner.id);
    const msg=await api(`/api/conversations/${state.conversation.id}/messages/`,{method:"POST",body:JSON.stringify(encrypted)});
    renderMessage(msg,text);input.value="";
  } catch(err){alert(err.message);}
  finally{input.disabled=false;input.focus();}
});
$("#fingerprint-btn").addEventListener("click",async()=>{
  if(!state.conversation)return;
  const remote=await api(`/api/keys/users/${state.conversation.partner.id}/`);
  $("#fingerprint-value").textContent=remote.fingerprint;
  state.fingerprintModal ||= new bootstrap.Modal($("#fingerprint-modal"));
  state.fingerprintModal.show();
});
$("#block-btn").addEventListener("click",async()=>{
  if(!state.conversation)return;
  if(!confirm(`Block ${state.conversation.partner.display_name}?`))return;
  await api(`/api/users/${state.conversation.partner.id}/block/`,{method:"POST",body:"{}"});
  if(state.socket)state.socket.close();
  state.conversation=null;$("#conversation-panel").classList.add("d-none");$("#welcome-panel").classList.remove("d-none");
  document.querySelector(".app-shell").classList.remove("chat-open");
  await loadContacts();
});
$("#contact-search-form").addEventListener("submit",e=>{
  e.preventDefault();
  const query=$("#contact-search-input").value.trim();
  if(query.length<3){$("#contact-search-results").innerHTML='<div class="search-hint">Enter at least 3 characters.</div>';return;}
  searchContacts(query);
});
$("#privacy-modal").addEventListener("shown.bs.modal",loadBlockedUsers);
$("#add-contact-modal").addEventListener("shown.bs.modal",()=>$("#contact-search-input").focus());
$("#add-contact-modal").addEventListener("hidden.bs.modal",()=>{
  $("#contact-search-input").value="";$("#contact-search-results").innerHTML="";
});
initVault().catch(e=>alert(e.message));
})();