'use strict';
// Les conversations du dossier, une par fichier, et la liste qui permet de les reprendre.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ID = /^[0-9a-z]+-[0-9a-f]+$/;
const newId = () => `${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;

// La première question sert de titre : aucun appel à une IA pour la nommer.
function titleOf(items) {
  const text = String(items.find((i) => i.role === 'user' && !i.handoff)?.text || '').replace(/\s+/g, ' ').trim();
  return text.length > 80 ? `${text.slice(0, 79)}…` : text || 'Sans titre';
}

class History {
  constructor(dir) { this.dir = dir; }
  file(id) {
    if (!ID.test(id)) throw new Error('identifiant de conversation invalide');
    return path.join(this.dir, `${id}.json`);
  }
  read(id) {
    try {
      const found = JSON.parse(fs.readFileSync(this.file(id), 'utf8'));
      return Array.isArray(found.items) ? found : undefined;
    } catch { return undefined; }
  }
  // La plus récente d'abord. Un fichier illisible est laissé en place, sans figurer dans la liste.
  list() {
    let names;
    try { names = fs.readdirSync(this.dir); } catch { return []; }
    return names.filter((n) => n.endsWith('.json')).map((n) => {
      const id = n.slice(0, -5), found = this.read(id);
      return found && { id, title: titleOf(found.items), date: found.date_modified };
    }).filter(Boolean).sort((a, b) => String(b.date).localeCompare(String(a.date)));
  }
  // extra : les sessions des IA, pour les reprendre et les effacer.
  save(id, items, extra = {}) {
    if (!items.length) return this.remove(id);
    const file = this.file(id);
    fs.mkdirSync(this.dir, { recursive: true });
    // Écrit à côté puis renomme : une fermeture brutale ne laisse pas un fichier à moitié écrit.
    fs.writeFileSync(`${file}.tmp`, JSON.stringify({ ...extra, date_modified: new Date().toISOString(), items }), { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
  }
  remove(id) { fs.rmSync(this.file(id), { force: true }); }
}

const when = (date) => new Date(date).toLocaleString('fr-BE', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

// La liste native de l'éditeur : on tape pour chercher, Entrée reprend, la corbeille supprime en deux clics.
function pickConversation({ vscode, list, current, open, remove }) {
  const picker = vscode.window.createQuickPick();
  picker.title = 'Conversations de ce dossier';
  picker.placeholder = 'Chercher dans les titres, Entrée pour reprendre';
  picker.matchOnDescription = true;
  const trash = { iconPath: new vscode.ThemeIcon('trash'), tooltip: 'Supprimer' };
  const sure = { iconPath: new vscode.ThemeIcon('check'), tooltip: 'Confirmer la suppression' };
  let armed;
  const draw = () => {
    picker.items = list().map((c) => ({
      id: c.id,
      label: c.working ? `$(loading~spin) ${c.title}` : c.unread ? `$(circle-filled) ${c.title}` : c.title,
      description: `${c.working ? 'en cours' : c.unread ? `non lu · ${when(c.date)}` : when(c.date)}${c.id === current() ? ' · ouverte' : ''}`,
      detail: c.id === armed ? 'Clique sur la coche pour supprimer définitivement, avec ses pièces jointes.' : undefined,
      buttons: c.busy ? [] : [c.id === armed ? sure : trash], // on arrête une réponse avant de supprimer
    }));
    if (!picker.items.length) picker.placeholder = 'Aucune conversation enregistrée pour ce dossier';
  };
  picker.onDidAccept(() => {
    const chosen = picker.selectedItems[0];
    picker.hide();
    if (chosen) open(chosen.id);
  });
  picker.onDidTriggerItemButton(({ item }) => {
    if (armed === item.id) { armed = undefined; remove(item.id); } else armed = item.id;
    draw();
  });
  picker.onDidHide(() => picker.dispose());
  draw();
  picker.show();
  return picker;
}

module.exports = { History, pickConversation, titleOf, newId };
