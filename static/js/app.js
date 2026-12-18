(() => {
"use strict";
const cfg = window.APP_CONFIG;
const $ = (s) => document.querySelector(s);
const state = { user: null, conversation: null, socket: null, notificationSocket: null, privateKey: null, publicKey: null, sharedKeys: new Map(), vaultModal: null, fingerprintModal: null, addContactModal: null, groupSettingsModal: null, settingsModal: null, slowModeInterval: null, contacts: [], conversations: [] };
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
  if (!response.ok) { const error = new Error(data.detail || data.username || data.display_name || "Request failed."); error.data=data; error.status=response.status; error.retry_after=data.retry_after||0; error.slow_mode_seconds=data.slow_mode_seconds||0; throw error; }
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
async function pairwiseEncryptFor(text, userId) {
  const remote=await api(`/api/keys/users/${userId}/`);
  const remoteKey=await crypto.subtle.importKey("spki",unb64(remote.public_key),{name:"ECDH",namedCurve:"P-256"},false,[]);
  const secret=await crypto.subtle.deriveBits({name:"ECDH",public:remoteKey},state.privateKey,256);
  const salt=crypto.getRandomValues(new Uint8Array(32));
  const material=await crypto.subtle.importKey("raw",secret,"HKDF",false,["deriveKey"]);
  const key=await crypto.subtle.deriveKey({name:"HKDF",hash:"SHA-256",salt,info:enc.encode("encrypted-messenger-message-v1")},material,{name:"AES-GCM",length:256},false,["encrypt"]);
  const nonce=crypto.getRandomValues(new Uint8Array(12));
  const aad=enc.encode(`conversation:${state.conversation.id}:recipient:${userId}`);
  const ciphertext=await crypto.subtle.encrypt({name:"AES-GCM",iv:nonce,additionalData:aad},key,enc.encode(text));
  return {ciphertext:b64(ciphertext),nonce:b64(nonce),salt:b64(salt)};
}
async function encryptGroupMessage(text) {
  // Refresh membership before every send so newly added/removed members receive the right envelope set.
  state.conversation=await api(`/api/conversations/${state.conversation.id}/group/`);
  const envelopes={};
  for(const member of state.conversation.members) envelopes[String(member.id)]=await pairwiseEncryptFor(text,member.id);
  return {ciphertext:JSON.stringify(envelopes),nonce:"group-envelope",salt:"group-envelope",crypto_version:"GROUP-ECDH-P256/HKDF-SHA256/AES-256-GCM-v1"};
}
async function decryptGroupMessage(msg) {
  const envelopes=JSON.parse(msg.ciphertext);
  const envelope=envelopes[String(cfg.currentUserId)];
  if(!envelope) return "[This message was sent before you joined the group]";
  const sender=await api(`/api/keys/users/${msg.sender_id}/`);
  const remoteKey=await crypto.subtle.importKey("spki",unb64(sender.public_key),{name:"ECDH",namedCurve:"P-256"},false,[]);
  const secret=await crypto.subtle.deriveBits({name:"ECDH",public:remoteKey},state.privateKey,256);
  const material=await crypto.subtle.importKey("raw",secret,"HKDF",false,["deriveKey"]);
  const key=await crypto.subtle.deriveKey({name:"HKDF",hash:"SHA-256",salt:unb64(envelope.salt),info:enc.encode("encrypted-messenger-message-v1")},material,{name:"AES-GCM",length:256},false,["decrypt"]);
  const aad=enc.encode(`conversation:${msg.conversation_id}:recipient:${cfg.currentUserId}`);
  const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv:unb64(envelope.nonce),additionalData:aad},key,unb64(envelope.ciphertext));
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
  const groupList=$("#group-list"); groupList.innerHTML="";
  const groups=conversations.filter(c=>c.is_group);
  if(!groups.length) groupList.innerHTML='<div class="empty-side compact-empty">No groups yet.</div>';
  groups.forEach(group=>{
    const button=document.createElement("button");button.type="button";button.className="contact-item group-contact";
    const avatar=document.createElement("span");avatar.className="avatar";avatar.textContent=(group.title||"G").slice(0,1).toUpperCase();
    const copy=document.createElement("span");copy.className="contact-copy";
    const name=document.createElement("strong");name.textContent=group.title;
    const sub=document.createElement("small");sub.textContent=`${group.members.length} members · ${group.slow_mode_seconds?`Slow Mode ${group.slow_mode_seconds}s`:"Slow Mode off"}`;
    copy.append(name,sub);button.append(avatar,copy);
    if(group.unread_count>0){const badge=document.createElement("span");badge.className="unread-badge";badge.textContent=group.unread_count>99?"99+":String(group.unread_count);button.append(badge);}
    if(state.conversation?.id===group.id)button.classList.add("active");
    button.addEventListener("click",()=>openGroupConversation(group));groupList.append(button);
  });
  const list=$("#contact-list"); list.innerHTML="";
  const directConversations=conversations.filter(c=>!c.is_group);
  const byPartner=new Map(directConversations.map(c=>[c.partner?.id,c]));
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
    if(conv?.unread_count>0){const badge=document.createElement("span");badge.className="unread-badge";badge.textContent=conv.unread_count>99?"99+":String(conv.unread_count);button.append(badge);}
    if(state.conversation?.partner?.id===user.id)button.classList.add("active");
    button.addEventListener("click",()=>openConversation(user,conv));
    const remove=document.createElement("button");remove.className="remove-contact";remove.type="button";remove.title="Remove contact";remove.textContent="×";
    remove.addEventListener("click",async e=>{e.stopPropagation();if(!confirm(`Remove ${user.display_name} from your contacts? Existing messages will remain in the database.`))return;try{await api(`/api/contacts/${user.id}/`,{method:"DELETE"});if(state.conversation?.partner?.id===user.id)closeConversation();await loadContacts();}catch(err){alert(err.message);}});
    row.append(button,remove);list.append(row);
  });
}
function closeConversation(){if(state.socket)state.socket.close();if(state.slowModeInterval)clearInterval(state.slowModeInterval);state.slowModeInterval=null;$("#message-input").disabled=false;$("#message-form button").disabled=false;state.conversation=null;$("#conversation-panel").classList.add("d-none");$("#welcome-panel").classList.remove("d-none");document.querySelector(".app-shell").classList.remove("chat-open");}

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
    if(notice.type === "profile_changed"){
      try{await loadContacts();}catch(e){}
      if(state.conversation?.partner?.id===notice.user_id){
        try{
          const updated=await api("/api/contacts/");
          const partner=updated.find(user=>user.id===notice.user_id);
          if(partner){state.conversation.partner=partner;$("#chat-name").textContent=partner.display_name;$("#chat-avatar").textContent=(partner.display_name||"?").slice(0,1).toUpperCase();}
        }catch(e){}
      }
      return;
    }
    if(notice.type === "group_changed"){
      try{await loadContacts();}catch(e){}
      if(state.conversation?.is_group && state.conversation.id===notice.conversation_id){
        if(notice.action === "deleted" ||
           ((notice.action === "member_removed" || notice.action === "member_left") &&
            notice.user_id === cfg.currentUserId)){
          closeConversation();
          return;
        }
        try{
          const updated=await api(`/api/conversations/${notice.conversation_id}/group/`);
          state.conversation=updated;
          $("#chat-name").textContent=updated.title;
          $("#chat-avatar").textContent=(updated.title||"G").slice(0,1).toUpperCase();
          $("#chat-status").textContent=`${updated.members.length} members · ${updated.slow_mode_seconds?`Slow Mode: ${updated.slow_mode_seconds}s`:"Slow Mode off"}`;
        }catch(e){closeConversation();}
      }
      return;
    }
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
  $("#group-settings-btn").hidden=true;$("#leave-group-btn").hidden=true;$("#fingerprint-btn").hidden=false;$("#block-btn").hidden=false;
  $("#chat-status").textContent="End-to-end encrypted";
  if(state.slowModeInterval)clearInterval(state.slowModeInterval);state.slowModeInterval=null;$("#message-input").disabled=false;$("#message-form button").disabled=false;
  document.querySelector(".app-shell").classList.add("chat-open");
  $("#messages").innerHTML='<div class="date-divider">END-TO-END ENCRYPTED CONVERSATION</div>';
  if(state.socket)state.socket.close();
  await loadMessages();
  await markConversationRead(conv.id);
  connectSocket(conv.id);
  connectNotifications();
  $("#message-input").focus();
}
async function openGroupConversation(group) {
  if(state.slowModeInterval)clearInterval(state.slowModeInterval);state.slowModeInterval=null;$("#message-input").disabled=false;$("#message-form button").disabled=false;
  state.conversation={...group};
  $("#welcome-panel").classList.add("d-none");$("#conversation-panel").classList.remove("d-none");
  $("#chat-name").textContent=group.title;$("#chat-avatar").textContent=(group.title||"G").slice(0,1).toUpperCase();
  $("#group-settings-btn").hidden=!group.is_admin;$("#leave-group-btn").hidden=!!group.is_admin;$("#fingerprint-btn").hidden=true;$("#block-btn").hidden=true;
  $("#chat-status").textContent=`${group.members.length} members · ${group.slow_mode_seconds?`Slow Mode: ${group.slow_mode_seconds}s`:"Slow Mode off"}`;
  document.querySelector(".app-shell").classList.add("chat-open");
  $("#messages").innerHTML='<div class="date-divider">END-TO-END ENCRYPTED GROUP CONVERSATION</div>';
  if(state.socket)state.socket.close();
  await loadMessages();await markConversationRead(group.id);connectSocket(group.id);connectNotifications();
  $("#message-input").focus();
}
function applySlowModeCountdown(seconds) {
  if(state.slowModeInterval)clearInterval(state.slowModeInterval);
  if(!state.conversation?.is_group || !state.conversation.slow_mode_seconds)return;
  const input=$("#message-input"),button=$("#message-form button"),status=$("#chat-status");
  let remaining=Math.max(1,Number(seconds)||state.conversation.slow_mode_seconds);
  input.disabled=true;button.disabled=true;
  const tick=()=>{if(remaining<=0){clearInterval(state.slowModeInterval);state.slowModeInterval=null;input.disabled=false;button.disabled=false;status.textContent=`${state.conversation.members.length} members · Slow Mode: ${state.conversation.slow_mode_seconds}s`;return;}status.textContent=`Slow Mode · You can send again in ${remaining}s`;remaining-=1;};
  tick();state.slowModeInterval=setInterval(tick,1000);
}
async function showGroupSettings() {
  if(!state.conversation?.is_group || !state.conversation.is_admin)return;
  try {
    const group=await api(`/api/conversations/${state.conversation.id}/group/`);state.conversation=group;
    $("#group-settings-title").value=group.title;$("#group-slow-mode").value=String(group.slow_mode_seconds);
    const members=$("#group-settings-members");members.innerHTML="";
    group.members.forEach(member=>{const row=document.createElement("div");row.className="group-member-row";const name=document.createElement("span");name.textContent=member.display_name+(member.id===group.created_by_id?" · Manager":"");row.append(name);if(group.is_admin&&member.id!==cfg.currentUserId){const remove=document.createElement("button");remove.type="button";remove.className="btn btn-sm btn-outline-danger";remove.textContent="Remove";remove.addEventListener("click",async()=>{if(!confirm(`Remove ${member.display_name} from this group?`))return;try{await api(`/api/conversations/${group.id}/members/`,{method:"DELETE",body:JSON.stringify({user_id:member.id})});await showGroupSettings();await loadContacts();}catch(err){alert(err.message);}});row.append(remove);}members.append(row);});
    const select=$("#group-add-member");select.innerHTML='<option value="">Select contact</option>';
    const existing=new Set(group.members.map(m=>m.id));state.contacts.filter(c=>!existing.has(c.id)&&c.has_public_key).forEach(c=>{const option=document.createElement("option");option.value=c.id;option.textContent=c.display_name;select.append(option);});
    state.groupSettingsModal ||= new bootstrap.Modal($("#group-settings-modal"));state.groupSettingsModal.show();
  } catch(err){alert(err.message);}
}
function renderGroupCreateMembers() {
  const container=$("#group-create-members");container.innerHTML="";
  const available=state.contacts.filter(c=>c.has_public_key);
  if(!available.length){container.innerHTML='<div class="search-hint">Add contacts and ask them to set up their encryption vault first.</div>';return;}
  available.forEach(user=>{const label=document.createElement("label");label.className="group-picker-row";const checkbox=document.createElement("input");checkbox.type="checkbox";checkbox.value=user.id;const text=document.createElement("span");text.textContent=user.display_name;label.append(checkbox,text);container.append(label);});
}
function renderMessage(msg,text) {
  const row=document.createElement("div");row.className="message-row"+(msg.sender_id===cfg.currentUserId?" mine":"");
  const bubble=document.createElement("div");bubble.className="bubble";bubble.textContent=text;
  const time=document.createElement("div");time.className="message-time";time.textContent=new Date(msg.created_at).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"});
  row.append(bubble,time);$("#messages").append(row);$("#messages").scrollTop=$("#messages").scrollHeight;
}
async function loadMessages() {
  const messages=await api(`/api/conversations/${state.conversation.id}/messages/`);
  for(const msg of messages){try{const plain=msg.crypto_version.startsWith("GROUP-")?await decryptGroupMessage(msg):await decryptMessage(msg);renderMessage(msg,plain);}catch(e){renderMessage(msg,"[Unable to decrypt this message]");}}
}
function connectSocket(id) {
  const scheme=location.protocol==="https:"?"wss":"ws";
  state.socket=new WebSocket(`${scheme}://${location.host}/ws/chat/${id}/`);
  state.socket.onmessage=async event=>{
    const msg=JSON.parse(event.data);
    if(msg.sender_id===cfg.currentUserId)return;
    try{const plain=msg.crypto_version.startsWith("GROUP-")?await decryptGroupMessage(msg):await decryptMessage(msg);renderMessage(msg,plain);}catch(e){renderMessage(msg,"[Unable to decrypt this message]");}
    if(state.conversation && state.conversation.id===id){markConversationRead(id).catch(()=>{});}
  };
  state.socket.onclose=()=>{};
}
$("#message-form").addEventListener("submit",async e=>{
  e.preventDefault();const input=$("#message-input"),text=input.value.trim();
  if(!text||!state.conversation)return;
  input.disabled=true;$("#message-form button").disabled=true;
  try {
    const encrypted=state.conversation.is_group?await encryptGroupMessage(text):await encryptMessage(text,state.conversation.partner.id);
    const msg=await api(`/api/conversations/${state.conversation.id}/messages/`,{method:"POST",body:JSON.stringify(encrypted)});
    renderMessage(msg,text);input.value="";
    if(state.conversation.is_group&&state.conversation.slow_mode_seconds)applySlowModeCountdown(state.conversation.slow_mode_seconds);
  } catch(err){alert(err.message);if(err.status===429&&err.retry_after){state.conversation.slow_mode_seconds=err.slow_mode_seconds||state.conversation.slow_mode_seconds;applySlowModeCountdown(err.retry_after);}}
  finally{if(!state.slowModeInterval){input.disabled=false;$("#message-form button").disabled=false;}input.focus();}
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
$("#create-group-modal").addEventListener("show.bs.modal",renderGroupCreateMembers);
$("#create-group-form").addEventListener("submit",async e=>{
  e.preventDefault();const form=e.currentTarget;const title=$("#group-title-input").value.trim();const memberIds=[...$("#group-create-members").querySelectorAll("input:checked")].map(x=>Number(x.value));
  if(!memberIds.length){alert("Select at least one member.");return;}
  const button=e.currentTarget.querySelector("button[type=submit]");button.disabled=true;
  try{const group=await api("/api/groups/",{method:"POST",body:JSON.stringify({title,member_ids:memberIds})});(bootstrap.Modal.getInstance($("#create-group-modal"))||bootstrap.Modal.getOrCreateInstance($("#create-group-modal"))).hide();form.reset();await loadContacts();await openGroupConversation(group);}
  catch(err){alert(err.message);}finally{button.disabled=false;}
});
$("#group-settings-btn").addEventListener("click",showGroupSettings);
$("#delete-group-btn").addEventListener("click",async()=>{
  if(!state.conversation?.is_group || !state.conversation.is_admin)return;
  const group=state.conversation;
  if(!confirm(`Permanently delete "${group.title}" for all members? All messages in this group will also be deleted. This cannot be undone.`))return;
  try{
    await api(`/api/conversations/${group.id}/group/`,{method:"DELETE"});
    if(state.groupSettingsModal)state.groupSettingsModal.hide();
    closeConversation();
    await loadContacts();
  }catch(err){alert(err.message);}
});
$("#leave-group-btn").addEventListener("click",async()=>{if(!state.conversation?.is_group||!confirm(`Leave ${state.conversation.title}?`))return;try{await api(`/api/conversations/${state.conversation.id}/leave/`,{method:"POST",body:"{}"});closeConversation();await loadContacts();}catch(err){alert(err.message);}});
$("#group-settings-form").addEventListener("submit",async e=>{
  e.preventDefault();if(!state.conversation?.is_group)return;
  try{const updated=await api(`/api/conversations/${state.conversation.id}/group/`,{method:"PATCH",body:JSON.stringify({title:$("#group-settings-title").value.trim(),slow_mode_seconds:Number($("#group-slow-mode").value)})});state.conversation=updated;$("#chat-name").textContent=updated.title;$("#chat-status").textContent=`${updated.members.length} members · ${updated.slow_mode_seconds?`Slow Mode: ${updated.slow_mode_seconds}s`:"Slow Mode off"}`;await loadContacts();alert("Group settings saved.");}
  catch(err){alert(err.message);}
});
$("#group-add-member-btn").addEventListener("click",async()=>{const userId=Number($("#group-add-member").value);if(!userId||!state.conversation?.is_group)return;try{const updated=await api(`/api/conversations/${state.conversation.id}/members/`,{method:"POST",body:JSON.stringify({user_id:userId})});state.conversation=updated;await showGroupSettings();await loadContacts();}catch(err){alert(err.message);}});
$("#contact-search-form").addEventListener("submit",e=>{
  e.preventDefault();
  const query=$("#contact-search-input").value.trim();
  if(query.length<3){$("#contact-search-results").innerHTML='<div class="search-hint">Enter at least 3 characters.</div>';return;}
  searchContacts(query);
});

function showSettingsPage(page){
  const pages=["home","profile","privacy","security","notifications","appearance"];
  if(!pages.includes(page))page="home";
  pages.forEach(name=>{const panel=$("#settings-"+name);if(panel)panel.hidden=name!==page;});
  const titles={home:"Settings",profile:"Profile",privacy:"Privacy",security:"Security",notifications:"Notifications",appearance:"Appearance"};
  $("#settings-title").textContent=titles[page];
  $("#settings-back-btn").hidden=page==="home";
  if(page==="profile")loadProfile();
  if(page==="privacy")loadBlockedUsers();
}
async function loadProfile(){
  try{const profile=await api("/accounts/profile/");$("#profile-username").value=profile.username||"";$("#profile-display-name").value=profile.display_name||"";$("#profile-phone").value=profile.phone_number||"";$("#profile-message").textContent="";$("#profile-username-error").textContent="";$("#profile-display-name-error").textContent="";}
  catch(err){$("#profile-message").textContent=err.message;}
}
$("#settings-modal").addEventListener("show.bs.modal",()=>showSettingsPage("home"));
$("#settings-modal").addEventListener("hidden.bs.modal",()=>showSettingsPage("home"));
document.querySelectorAll("[data-settings-page]").forEach(button=>button.addEventListener("click",()=>showSettingsPage(button.dataset.settingsPage)));
$("#settings-back-btn").addEventListener("click",()=>showSettingsPage("home"));
$("#profile-form").addEventListener("submit",async event=>{
  event.preventDefault();
  const button=$("#profile-save-btn");button.disabled=true;button.textContent="Saving…";
  $("#profile-username-error").textContent="";$("#profile-display-name-error").textContent="";$("#profile-message").textContent="";
  try{
    const profile=await api("/accounts/profile/",{method:"PATCH",body:JSON.stringify({username:$("#profile-username").value.trim(),display_name:$("#profile-display-name").value.trim()})});
    const meta=document.querySelector(".profile-meta");meta.querySelector("strong").textContent=profile.display_name;meta.querySelector("small").textContent=`@${profile.username} · ${profile.phone_number}`;
    document.querySelector(".profile-row .avatar").textContent=(profile.display_name||"?").slice(0,1).toUpperCase();cfg.currentUserName=profile.display_name;
    $("#profile-message").textContent="Profile updated successfully.";$("#profile-message").className="small mt-2 text-success";
    await loadContacts();
  }catch(err){
    if(err.data?.username)$("#profile-username-error").textContent=err.data.username;
    if(err.data?.display_name)$("#profile-display-name-error").textContent=err.data.display_name;
    $("#profile-message").textContent=err.data?.username||err.data?.display_name?"Please correct the highlighted fields.":err.message;
  }finally{button.disabled=false;button.textContent="Save profile";}
});
$("#add-contact-modal").addEventListener("shown.bs.modal",()=>$("#contact-search-input").focus());
$("#add-contact-modal").addEventListener("hidden.bs.modal",()=>{
  $("#contact-search-input").value="";$("#contact-search-results").innerHTML="";
});
initVault().catch(e=>alert(e.message));
})();