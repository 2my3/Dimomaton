// script/gallery-api.js
//
// À brancher sur ton serveur Express existant (celui qui gère déjà /upload).
// Ce fichier est rangé dans le dossier /script, à côté de server.js (à la racine).
//
// Utilisation dans ton server.js :
//
//   const express = require('express');
//   const app = express();
//   require('./script/gallery-api')(app, express);
//
// Ça ajoute deux choses :
//   - GET /api/gallery   -> liste JSON de toutes les prises (photo/vidéo/son)
//   - GET /last-photo    -> { url } de la dernière photo (pour print.html)
//   - /data/...          -> sert les fichiers médias en statique pour les
//                           afficher / télécharger depuis la page galerie
//
// Structure réelle produite par index.html / server.js :
//   data/
//     2026-09-04_14-32-07/
//       2026-09-04_14-32-07.png
//       2026-09-04_14-32-07.mp4   (anciennes prises : .webm)
//       2026-09-04_14-32-07.mp3   (anciennes prises : .wav)
//
// Le nom du dossier (= eventId) encode déjà la date/heure exacte du
// déclenchement ; on le parse en priorité, avec la date de création du
// dossier comme filet de sécurité si jamais le format venait à changer.

const fs = require('fs');
const path = require('path');

// Le fichier est dans /script : le dossier data est un niveau au-dessus (racine du projet)
const DATA_DIR = path.join(__dirname, '..', 'data');

// "2026-09-04_14-32-07" -> Date correspondante, ou null si le format ne colle pas
function parseEventIdDate(eventId) {
  const match = /^(\d{4})-(\d{2})-(\d{2})_(\d{2})-(\d{2})-(\d{2})$/.exec(eventId);
  if (!match) return null;
  const [, y, mo, d, h, mi, s] = match.map(Number);
  const date = new Date(y, mo - 1, d, h, mi, s);
  return isNaN(date.getTime()) ? null : date;
}

function listEvents() {
  if (!fs.existsSync(DATA_DIR)) return [];

  const folders = fs.readdirSync(DATA_DIR).filter((name) => {
    try {
      return fs.statSync(path.join(DATA_DIR, name)).isDirectory();
    } catch (e) {
      return false;
    }
  });

  const events = folders.map((folder) => {
    const folderPath = path.join(DATA_DIR, folder);
    const files = fs.readdirSync(folderPath);

    const image = files.find((f) => f.toLowerCase().endsWith('.png'));
    // Nouveaux formats (mp4 / mp3) en priorité, anciens (webm / wav) conservés pour les prises déjà enregistrées
    const findExt = (...exts) => {
      for (const ext of exts) {
        const f = files.find((n) => n.toLowerCase().endsWith(ext));
        if (f) return f;
      }
      return undefined;
    };
    const video = findExt('.mp4', '.webm');
    const audio = findExt('.mp3', '.wav');

    let date = parseEventIdDate(folder);
    if (!date) {
      const stat = fs.statSync(folderPath);
      date = stat.birthtime && stat.birthtime.getTime() > 0 ? stat.birthtime : stat.mtime;
    }

    return {
      folder,
      date: date.toISOString(),
      image: image ? `/data/${encodeURIComponent(folder)}/${encodeURIComponent(image)}` : null,
      video: video ? `/data/${encodeURIComponent(folder)}/${encodeURIComponent(video)}` : null,
      audio: audio ? `/data/${encodeURIComponent(folder)}/${encodeURIComponent(audio)}` : null,
    };
  });

  // On ne garde que les prises qui ont au moins une photo (sinon rien à afficher)
  const withImage = events.filter((e) => e.image);

  // Tri chronologique, du plus ancien au plus récent (comme sur la galerie de référence)
  withImage.sort((a, b) => new Date(a.date) - new Date(b.date));

  return withImage;
}

module.exports = function attachGalleryApi(app, express) {
  app.use('/data', express.static(DATA_DIR));

  // Dernière photo prise (utilisé par print.html) -> { url: "/data/<dossier>/<fichier>.png" }
  app.get('/last-photo', (req, res) => {
    try {
      const events = listEvents();
      if (!events.length) return res.status(404).json({ error: 'Aucune photo' });
      res.json({ url: events[events.length - 1].image });
    } catch (err) {
      console.error('Erreur /last-photo :', err);
      res.status(500).json({ error: 'Impossible de lire le dossier data.' });
    }
  });

  app.get('/api/gallery', (req, res) => {
    try {
      res.json(listEvents());
    } catch (err) {
      console.error('Erreur /api/gallery :', err);
      res.status(500).json({ error: 'Impossible de lire le dossier data.' });
    }
  });
};
