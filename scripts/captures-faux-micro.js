// Un faux micro et une fausse voix pour les captures de la conversation vocale (scripts/captures.ts), lus par Chrome
// avant les scripts de la page : la reconnaissance « entend » une phrase écrite d'avance, mot à mot, et la synthèse fait
// semblant de lire. captures.ts ajoute à la suite le réglage de chaque capture, dans window.__voix :
//   mots : la phrase entendue ; finir : la phrase se termine (et part à Hive) ; tenir : la réponse de Hive se lit sans fin.
window.__voix = { mots: [], finir: false, tenir: false, delai: 280 };

class FausseReconnaissance {
  constructor() {
    this.lang = 'fr-FR';
    this.interimResults = true;
    this.onresult = this.onerror = this.onend = null;
  }
  start() {
    const voix = window.__voix;
    let entendus = 0;
    const suivant = () => {
      if (this.arretee) return;
      if (entendus < voix.mots.length) {
        entendus++;
        this.onresult?.({ results: [[{ transcript: voix.mots.slice(0, entendus).join(' ') }]] });
        setTimeout(suivant, voix.delai);
      } else if (voix.finir) {
        this.onend?.();
      }
    };
    setTimeout(suivant, 500);
  }
  stop() {
    this.arretee = true;
    this.onend?.();
  }
  abort() {
    this.arretee = true;
  }
}
window.SpeechRecognition = window.webkitSpeechRecognition = FausseReconnaissance;

// Sans clé Google, Hive lit avec la voix de l'appareil : la synthèse du navigateur, remplacée ici. « Je t'écoute. »
// se lit vite ; la réponse de Hive reste en cours si la capture la veut pendant qu'il parle.
const synthese = window.speechSynthesis;
synthese.getVoices = () => [];
synthese.cancel = () => {};
synthese.speak = (phrase) => {
  if (window.__voix.tenir && !phrase.text.startsWith('Je t')) return;
  setTimeout(() => phrase.onend?.(), 400);
};
