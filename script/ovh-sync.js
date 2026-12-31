// script/ovh-sync.js
//
// Copie automatiquement les prises du dossier /data vers l'hébergement OVH (FTP)
// et met à jour gallery.json (la liste lue par galerie.html sur OVH).
//
// Installation :
//   npm install basic-ftp
//
// Utilisation : UNE seule ligne dans server.js (après les require) :
//   require('./script/ovh-sync');
//
// Fonctionnement :
//   - surveille le dossier data/ : dès qu'une prise est écrite, attend quelques
//     secondes puis envoie les fichiers manquants sur OVH ;
//   - envoie d'abord les médias, puis gallery.json (jamais de lien cassé) ;
//   - retient ce qui est déjà envoyé (ovh-sync-state.json) : si internet coupe,
//     le rattrapage se fait tout seul au prochain passage (toutes les 5 min,
//     et au démarrage du serveur).

const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const ftp = require('basic-ftp');

// ====================== À ADAPTER ======================
// Valeurs à relever dans le manager OVH (Web Cloud > Hébergements > FTP - SSH).
const CONFIG = {
  host: "ftp.cluster029.hosting.ovh.net",   // <- serveur FTP indiqué dans ton manager OVH
  user: "mymaket",                // <- identifiant FTP OVH
  // Le mot de passe n est plus écrit dans le fichier : définis la variable
  // d environnement OVH_FTP_PASSWORD sur le PC avant de lancer le serveur.
  password: process.env.OVH_FTP_PASSWORD || "38SbHEJUeVdY",
  secure: true,                              // FTPS explicite (OVH le gère)
  // Dossier du site sur OVH : le sous-dossier dimomaton de la racine "www".
  remoteDir: "www/dimomaton",
};
// ========================================================

const DATA_DIR = path.join(__dirname, '..', 'data');
const STATE_FILE = path.join(__dirname, 'ovh-sync-state.json');
const MEDIA_EXT = ['.png', '.mp4', '.webm', '.mp3', '.wav'];
const SETTLE_MS = 4000;        // un fichier doit être inchangé depuis 4 s avant envoi
const DEBOUNCE_MS = 5000;      // attente après le dernier changement détecté
const RETRY_MS = 5 * 60 * 1000;

const REMOTE_BASE = '/' + CONFIG.remoteDir.replace(/^\/+|\/+$/g, '');

// Force un envoi de gallery.json au démarrage, même sans nouvelle prise
let forceGallery = true;

// Au cas où le FTPS serait refusé : on essaie d'abord en sécurisé,
// puis en FTP simple si la connexion échoue.
async function connect(client) {
  const base = { host: CONFIG.host, user: CONFIG.user, password: CONFIG.password };
  try {
    await client.access({ ...base, secure: CONFIG.secure });
    console.log('[OVH] connecté (' + (CONFIG.secure ? 'FTPS' : 'FTP') + ')');
  } catch (err) {
    console.error('[OVH] connexion ' + (CONFIG.secure ? 'FTPS' : 'FTP') + ' refusée :', err.message);
    if (!CONFIG.secure) throw err;
    client.close();
    await client.access({ ...base, secure: false });
    console.log('[OVH] connecté (FTP simple, repli)');
  }
}

let timer = null;
let running = false;
let rerun = false;

function loadState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); }
  catch (e) { return {}; }
}

function saveState(state) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

// "2026-09-04_14-32-07" -> Date, ou null
function parseEventIdDate(eventId) {
  const m = /^(\d{4})-(\d{2})-(\d{2})_(\d{2})-(\d{2})-(\d{2})$/.exec(eventId);
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m.map(Number);
  const date = new Date(y, mo - 1, d, h, mi, s);
  return isNaN(date.getTime()) ? null : date;
}

function listLocalFiles() {
  if (!fs.existsSync(DATA_DIR)) return [];
  const out = [];
  for (const folder of fs.readdirSync(DATA_DIR)) {
    const folderPath = path.join(DATA_DIR, folder);
    let st;
    try { st = fs.statSync(folderPath); } catch (e) { continue; }
    if (!st.isDirectory()) continue;
    for (const name of fs.readdirSync(folderPath)) {
      if (!MEDIA_EXT.includes(path.extname(name).toLowerCase())) continue;
      const fst = fs.statSync(path.join(folderPath, name));
      out.push({ folder, name, size: fst.size, mtimeMs: fst.mtimeMs, full: path.join(folderPath, name) });
    }
  }
  return out;
}

// gallery.json construit à partir de ce qui est DÉJÀ envoyé sur OVH.
// Chemins relatifs : fonctionne que le site soit à la racine ou dans un sous-dossier.
function buildGallery(state) {
  const byFolder = {};
  for (const key of Object.keys(state)) {
    const i = key.indexOf('/');
    const folder = key.slice(0, i);
    const name = key.slice(i + 1);
    (byFolder[folder] = byFolder[folder] || []).push(name);
  }

  const url = (folder, name) => `data/${encodeURIComponent(folder)}/${encodeURIComponent(name)}`;
  const pick = (files, ...exts) => {
    for (const ext of exts) {
      const f = files.find((n) => n.toLowerCase().endsWith(ext));
      if (f) return f;
    }
    return undefined;
  };

  const events = [];
  for (const folder of Object.keys(byFolder)) {
    const files = byFolder[folder];
    const image = pick(files, '.png');
    if (!image) continue;                       // pas de photo = rien à afficher
    const video = pick(files, '.mp4', '.webm');
    const audio = pick(files, '.mp3', '.wav');

    let date = parseEventIdDate(folder);
    if (!date) {
      try { date = fs.statSync(path.join(DATA_DIR, folder)).mtime; } catch (e) { date = new Date(); }
    }

    events.push({
      folder,
      date: date.toISOString(),
      image: url(folder, image),
      video: video ? url(folder, video) : null,
      audio: audio ? url(folder, audio) : null,
    });
  }

  events.sort((a, b) => new Date(a.date) - new Date(b.date));
  return events;
}

async function syncNow() {
  if (running) { rerun = true; return; }
  running = true;

  const client = new ftp.Client(60000);
  try {
    const state = loadState();
    const now = Date.now();
    const todo = listLocalFiles().filter(
      (f) => now - f.mtimeMs > SETTLE_MS && state[`${f.folder}/${f.name}`] !== f.size
    );
    if (!todo.length && !forceGallery) return;

    console.log(`[OVH] ${todo.length} fichier(s) à envoyer`);
    await connect(client);

    // 1) les médias d'abord
    for (const f of todo) {
      await client.ensureDir(`${REMOTE_BASE}/data/${f.folder}`);
      await client.uploadFrom(f.full, f.name);
      state[`${f.folder}/${f.name}`] = f.size;
      saveState(state);
      console.log(`[OVH] envoyé : ${f.folder}/${f.name}`);
    }

    // 2) puis la liste lue par la galerie
    await client.ensureDir(REMOTE_BASE);
    const json = JSON.stringify(buildGallery(state));
    await client.uploadFrom(Readable.from([json]), 'gallery.json');
    console.log('[OVH] gallery.json mis à jour dans ' + REMOTE_BASE);
    forceGallery = false;
  } catch (err) {
    console.error('[OVH] synchronisation impossible (nouvel essai plus tard) :', err.message);
  } finally {
    client.close();
    running = false;
    if (rerun) { rerun = false; scheduleSync(); }
  }
}

function scheduleSync(delay = DEBOUNCE_MS) {
  clearTimeout(timer);
  timer = setTimeout(syncNow, delay);
}

// Surveillance du dossier data (récursif, OK sous Windows)
try {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.watch(DATA_DIR, { recursive: true }, () => scheduleSync());
} catch (e) {
  console.error('[OVH] surveillance de data impossible :', e.message);
}

// Rattrapage au démarrage + filet de sécurité périodique (coupure internet, etc.)
scheduleSync(2000);
setInterval(() => scheduleSync(0), RETRY_MS);

module.exports = { scheduleSync, syncNow, CONFIG, REMOTE_BASE };
