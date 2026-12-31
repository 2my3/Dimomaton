// Serveur Dimomaton
// - sert index.html (et tout autre fichier statique) à la racine du projet
// - reçoit les événements du navigateur sur POST /upload
// - range chaque événement dans data/<eventId>/ (eventId = date-heure fournie par le client)
//   avec les 3 fichiers nommés eventId.png / eventId.webm / eventId.wav

const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');

const app = express();
const PORT = process.env.PORT || 3000;
// server.js est dans /script : la racine du projet est un niveau au-dessus
const PROJECT_ROOT = path.join(__dirname, '..');
const DATA_DIR = path.join(PROJECT_ROOT, 'data');

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

// Ne garde que des caractères sûrs pour un nom de dossier/fichier
function sanitize(name) {
  return (name || '').toString().replace(/[^a-zA-Z0-9_\-]/g, '');
}

// Le champ "eventId" est ajouté avant les fichiers dans le FormData envoyé
// par la page (voir uploadEvent() dans index.html), donc req.body.eventId
// est déjà disponible quand multer traite les fichiers du même envoi.
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const eventId = sanitize(req.body.eventId) || ('inconnu_' + Date.now());
    const eventDir = path.join(DATA_DIR, eventId);
    fs.mkdirSync(eventDir, { recursive: true });
    cb(null, eventDir);
  },

  filename: (req, file, cb) => {
    // originalname = "<eventId>.png" / ".webm" / ".wav", déjà fixé côté client
    cb(
      null,
      sanitize(path.parse(file.originalname).name) +
      path.extname(file.originalname)
    );
  }
});

const upload = multer({
  storage,
  limits: {
    fileSize: 500 * 1024 * 1024
  }
});

// On ne publie que ce dont le site a besoin (et pas server.js, package.json, etc.) :
// les pages HTML de la racine + le dossier images/
const PUBLIC_PAGES = ['index.html', 'galerie.html', 'print.html'];

app.get('/', (req, res) => {
  res.sendFile(path.join(PROJECT_ROOT, 'index.html'));
});

PUBLIC_PAGES.forEach((page) => {
  app.get('/' + page, (req, res) => {
    res.sendFile(path.join(PROJECT_ROOT, page), (err) => {
      if (err) res.status(404).send('Page introuvable');
    });
  });
});

app.use('/images', express.static(path.join(PROJECT_ROOT, 'images')));

// Page galerie : liste des prises (GET /api/gallery) + fichiers médias (/data/...)
require('./gallery-api')(app, express);

// QR code de téléchargement de la photo (page print.html) : voir qr-routes.js
require('./qr-routes')(app, express);

// Copie automatique de chaque prise vers l'hébergement web (FTP) : voir ovh-sync.js
require('./ovh-sync');

app.post(
  '/upload',
  upload.fields([
    { name: 'snapshot', maxCount: 1 },
    { name: 'video', maxCount: 1 },
    { name: 'audio', maxCount: 1 }
  ]),

  (req, res) => {
    const eventId = sanitize(req.body.eventId);

    const files = Object.values(req.files || {})
      .flat()
      .map((f) => f.filename);

    console.log('');
    console.log('=================================');
    console.log('📸 NOUVELLE PHOTO REÇUE');
    console.log('=================================');

    if (!files.length) {
      console.log('❌ Aucun fichier reçu');
      return res.status(400).json({
        ok: false,
        error: 'Aucun fichier reçu'
      });
    }

    console.log('✅ Photo enregistrée :');

    files.forEach((filename) => {
      console.log(filename);
    });

    console.log('📁 Dossier :');
    console.log(DATA_DIR);

    console.log('=================================');
    console.log('');

    res.json({
      ok: true,
      eventId,
      files
    });
  }
);

// Fermeture du navigateur depuis l'icône de index.html.
// Réservé aux requêtes venant de la machine elle-même (localhost).
// Processus à fermer : modifiable avec la variable d'environnement BROWSER_PROCESSES
// (noms séparés par des virgules, ex. "chrome.exe" ou "firefox.exe").
const BROWSER_PROCESSES = (
  process.env.BROWSER_PROCESSES ||
  (process.platform === 'win32'
    ? 'chrome.exe,msedge.exe,firefox.exe,brave.exe'
    : 'chrome,chromium,chromium-browser,firefox,brave,brave-browser')
).split(',').map((n) => n.trim()).filter(Boolean);

app.post('/quit-browser', (req, res) => {
  const ip = req.socket.remoteAddress || '';
  const isLocal = ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
  if (!isLocal) return res.status(403).json({ ok: false, error: 'Réservé à la machine locale' });

  const { exec } = require('child_process');
  const cmd = process.platform === 'win32'
    ? 'taskkill /F ' + BROWSER_PROCESSES.map((n) => '/IM ' + n).join(' ')
    : BROWSER_PROCESSES.map((n) => 'pkill -f ' + n).join('; ');

  res.json({ ok: true });
  // petit délai pour laisser partir la réponse avant de fermer le navigateur
  setTimeout(() => exec(cmd, () => {}), 200);
});

app.use((err, req, res, next) => {
  console.error('Erreur upload :', err);
  res.status(500).json({
    ok: false,
    error: err.message
  });
});

app.listen(PORT, () => {
  console.log('');
  console.log('=================================');
  console.log('🚀 DIMOMATON');
  console.log('=================================');
  console.log(`🌐 http://localhost:${PORT}`);
  console.log(`📁 Photos : ${DATA_DIR}`);
  console.log('=================================');
  console.log('');
});

