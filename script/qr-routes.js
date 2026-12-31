// script/qr-routes.js
//
// QR code de téléchargement de la photo (100 % Node, rien d'autre à installer).
// Branché dans server.js par :   require('./qr-routes')(app, express);
//
// Ajoute :
//   POST /qr/save                 -> reçoit la photo cadrée (JPEG) et renvoie l'adresse à mettre dans le QR
//   GET  /qr/d/<jeton>            -> page ouverte par le téléphone après le scan (aperçu + bouton Télécharger)
//   GET  /qr/d/<jeton>/photo.jpg  -> l'image
//   GET  /qr/d/<jeton>/download   -> téléchargement direct
//   GET  /qr/qr2my3.js, /qr/fonts/ -> bibliothèque du QR "2my3" + polices (utilisées par print.html)
//
// Les photos sont rangées dans /qr/photos (jamais accessibles directement : uniquement via un jeton
// aléatoire de 16 caractères) et supprimées automatiquement après KEEP_DAYS jours.
// Chaque photo est AUSSI envoyée sur le site web (qr/photos/<jeton>.jpg) : le QR code pointe alors vers
// PUBLIC_URL/photo.html?t=<jeton>, accessible depuis n'importe quel réseau (4G, autre wifi...).

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const ftp = require('basic-ftp');
const { Readable } = require('stream');
const { CONFIG, REMOTE_BASE } = require('./ovh-sync');   // mêmes identifiants FTP que la synchro des prises

// ================= RÉGLAGES =================
// Adresse du PC que les TÉLÉPHONES utilisent (jamais "localhost").
const PUBLIC_HOST = '192.168.1.13';
// Adresse PUBLIQUE du site : c'est elle qui est mise dans le QR code (page photo.html du site web).
// Le site est dans le sous-dossier /dimomaton du site principal (HTTPS OVH).
const PUBLIC_URL = 'https://2my3-maker.ovh/dimomaton';
const KEEP_DAYS = 7;            // les photos du QR sont supprimées après N jours
// ============================================

// Ce fichier est dans /script : le dossier "qr" est à la racine du projet
const QR_DIR = path.join(__dirname, '..', 'qr');
const PHOTOS_DIR = path.join(QR_DIR, 'photos');
const TOKEN = /^[a-f0-9]{16}$/;
const REMOTE_PHOTOS = REMOTE_BASE + '/qr/photos';   // dossier des photos sur le site web
let lastRemoteCleanup = 0;
let indexPlaced = false;

fs.mkdirSync(PHOTOS_DIR, { recursive: true });

function cleanup() {
  const limit = Date.now() - KEEP_DAYS * 86400e3;
  fs.readdir(PHOTOS_DIR, (err, files) => {
    if (err) return;
    files.forEach((f) => {
      const p = path.join(PHOTOS_DIR, f);
      fs.stat(p, (e, st) => { if (!e && st.mtimeMs < limit) fs.unlink(p, () => {}); });
    });
  });
}
cleanup();
setInterval(cleanup, 6 * 3600e3).unref();

// Envoie la photo sur le site web (FTP) puis, au plus une fois par heure, supprime les vieilles photos du site
async function uploadToWeb(localFile, token) {
  // Jusqu'à 3 essais : la synchro des prises (ovh-sync.js) peut utiliser le FTP au même moment
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await uploadOnce(localFile, token);
      return;
    } catch (e) {
      lastErr = e;
      console.error(`[QR] envoi sur le site : essai ${attempt}/3 échoué :`, e.code || '', e.message);
      if (attempt < 3) await new Promise((r) => setTimeout(r, 2000));
    }
  }
  throw lastErr;
}

async function uploadOnce(localFile, token) {
  const client = new ftp.Client(15000);
  try {
    await client.access({ host: CONFIG.host, user: CONFIG.user, password: CONFIG.password, secure: CONFIG.secure });
    await client.ensureDir(REMOTE_PHOTOS);
    if (!indexPlaced) {                       // page vide : empêche d'afficher la liste des photos du dossier
      await client.uploadFrom(Readable.from(['<!doctype html><title></title>']), 'index.html');
      indexPlaced = true;
    }
    await client.uploadFrom(localFile, token + '.jpg');

    if (Date.now() - lastRemoteCleanup > 3600e3) {
      lastRemoteCleanup = Date.now();
      const limit = Date.now() - KEEP_DAYS * 86400e3;
      for (const f of await client.list()) {
        if (/^[a-f0-9]{16}\.jpg$/.test(f.name) && f.modifiedAt && f.modifiedAt.getTime() < limit) {
          await client.remove(f.name);
        }
      }
    }
  } finally {
    client.close();
  }
}

// Si l'envoi échoue (internet coupé, FTP occupé...), on réessaie tout seul en arrière-plan :
// le QR code pointe déjà vers le site, la photo y apparaît dès que l'envoi réussit.
function retryInBackground(file, token, attempt = 1) {
  const MAX = 20;                       // 20 essais x 15 s = 5 minutes
  setTimeout(async () => {
    try {
      await uploadToWeb(file, token);
      console.log(`[QR] photo envoyée sur le site (essai différé ${attempt}) : ${token}.jpg`);
    } catch (e) {
      console.error(`[QR] essai différé ${attempt}/${MAX} échoué :`, e.message);
      if (attempt < MAX) retryInBackground(file, token, attempt + 1);
    }
  }, 15000).unref();
}

const NOT_FOUND = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<body style="font-family:serif;text-align:center;padding:3em;background:#111;color:#d8b25a">Photo introuvable.</body>';

module.exports = function attachQrRoutes(app, express) {
  // Seuls la bibliothèque et les polices sont publiques (PAS le dossier photos)
  app.get('/qr/qr2my3.js', (req, res) => res.sendFile(path.join(QR_DIR, 'qr2my3.js')));
  app.use('/qr/fonts', express.static(path.join(QR_DIR, 'fonts')));

  // Reçoit la photo cadrée (JPEG brut) -> renvoie l'adresse que le QR doit contenir
  app.post('/qr/save', express.raw({ type: 'image/jpeg', limit: '12mb' }), (req, res) => {
    const b = req.body;
    if (!Buffer.isBuffer(b) || b.length < 1000 || b[0] !== 0xFF || b[1] !== 0xD8 || b[2] !== 0xFF) {
      return res.status(415).json({ error: 'JPEG attendu' });
    }
    const token = crypto.randomBytes(8).toString('hex');
    const file = path.join(PHOTOS_DIR, token + '.jpg');
    fs.writeFile(file, b, async (err) => {
      if (err) return res.status(500).json({ error: 'Écriture impossible' });

      // L'adresse du QR code est TOUJOURS celle du site web (jamais l'adresse du PC).
      const url = `${PUBLIC_URL}/photo.html?t=${token}`;
      let online = false;

      try {
        await uploadToWeb(file, token);
        online = true;
        console.log(`[QR] photo envoyée sur le site : ${token}.jpg`);
      } catch (e) {
        console.error('[QR] envoi sur le site impossible pour le moment, nouveaux essais automatiques :', e.message);
        console.error('[QR] pour voir la cause exacte, ouvre http://localhost:' + req.socket.localPort + '/qr/test-ftp dans le navigateur du PC');
        retryInBackground(file, token);
      }
      res.set('Cache-Control', 'no-store').json({ token, url, online });
    });
  });

  // Diagnostic de l'envoi vers le site (réservé au PC lui-même) : http://localhost:3000/qr/test-ftp
  app.get('/qr/test-ftp', async (req, res) => {
    const ip = req.socket.remoteAddress || '';
    if (!(ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1')) return res.status(403).json({ ok: false, error: 'Réservé au PC du serveur' });
    const client = new ftp.Client(15000);
    try {
      await client.access({ host: CONFIG.host, user: CONFIG.user, password: CONFIG.password, secure: CONFIG.secure });
      await client.ensureDir(REMOTE_PHOTOS);
      await client.uploadFrom(Readable.from(['test']), 'test-ftp.txt');
      await client.remove('test-ftp.txt');
      res.json({ ok: true, message: 'Connexion et envoi réussis', dossier: REMOTE_PHOTOS });
    } catch (e) {
      res.status(500).json({ ok: false, code: e.code || null, error: e.message, dossier: REMOTE_PHOTOS });
    } finally {
      client.close();
    }
  });

  function fileOf(req, res) {
    const t = req.params.token;
    const f = TOKEN.test(t) && path.join(PHOTOS_DIR, t + '.jpg');
    if (!f || !fs.existsSync(f)) { res.status(404).type('html').send(NOT_FOUND); return null; }
    return f;
  }

  // Page ouverte par le téléphone après le scan
  app.get('/qr/d/:token', (req, res) => {
    if (!fileOf(req, res)) return;
    const t = req.params.token;
    res.type('html').send(`<!doctype html>
<html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Votre photo – Dimomaton</title>
<style>
  body{margin:0;background:#111;color:#d8b25a;font-family:Georgia,serif;text-align:center;padding:18px 14px 40px}
  img{max-width:100%;height:auto;box-shadow:0 6px 24px #000a;border-radius:2px}
  .btn{display:inline-block;margin-top:22px;padding:14px 30px;background:#880015;color:#fdf9f1;
       border:2px solid #b88630;border-radius:40px;text-decoration:none;font-size:18px;letter-spacing:.06em}
  p{opacity:.8;font-size:14px;margin:16px 0 0}
</style></head><body>
<img src="/qr/d/${t}/photo.jpg" alt="Votre photo">
<br><a class="btn" href="/qr/d/${t}/download">Télécharger ma photo</a>
<p>Sur iPhone : appui long sur la photo puis « Enregistrer dans Photos ».</p>
</body></html>`);
  });

  app.get('/qr/d/:token/photo.jpg', (req, res) => {
    const f = fileOf(req, res);
    if (f) res.set('Cache-Control', 'private, max-age=3600').type('jpeg').sendFile(f);
  });

  app.get('/qr/d/:token/download', (req, res) => {
    const f = fileOf(req, res);
    if (f) res.download(f, `dimomaton-${req.params.token}.jpg`);
  });
};
