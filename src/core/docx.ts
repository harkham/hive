// Le texte d'un fichier Word (.docx), pour drive_lire : un CV, une lettre. Un .docx est une archive zip de fichiers XML ;
// le texte est dans word/document.xml (et les en-têtes et pieds de page à côté). Lu ici avec zlib, sans dépendance : les
// paragraphes deviennent des lignes, les cellules d'un tableau aussi, la mise en forme et les images sont ignorées.
import zlib from 'node:zlib';

/** Au plus, une fois décompressé, pour un fichier de l'archive : un document piégé ne remplit pas la mémoire. */
const MAX_INFLATED_BYTES = 20_000_000;

const illisible = () => new Error('Fichier Word illisible (ce n’est pas un .docx valide, ou il est protégé par un mot de passe).');

/** Les fichiers d'une archive zip, par nom, lus à la demande (méthodes « stocké » et « deflate », sans zip64). */
function lireZip(zip: Buffer): Map<string, () => Buffer> {
  // La fin du répertoire central : dans les 22 derniers octets, plus un commentaire de 65 535 octets au plus.
  let fin = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 65_535); i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      fin = i;
      break;
    }
  }
  if (fin < 0) throw illisible();
  const fichiers = new Map<string, () => Buffer>();
  let p = zip.readUInt32LE(fin + 16);
  for (let n = zip.readUInt16LE(fin + 10); n > 0; n--) {
    if (p + 46 > zip.length || zip.readUInt32LE(p) !== 0x02014b50) throw illisible();
    const methode = zip.readUInt16LE(p + 10);
    const taille = zip.readUInt32LE(p + 20);
    const nom = zip.toString('utf8', p + 46, p + 46 + zip.readUInt16LE(p + 28));
    const entete = zip.readUInt32LE(p + 42);
    fichiers.set(nom, () => {
      if (entete + 30 > zip.length || zip.readUInt32LE(entete) !== 0x04034b50) throw illisible();
      const debut = entete + 30 + zip.readUInt16LE(entete + 26) + zip.readUInt16LE(entete + 28);
      const donnees = zip.subarray(debut, debut + taille);
      if (methode === 0) return donnees;
      if (methode === 8) return zlib.inflateRawSync(donnees, { maxOutputLength: MAX_INFLATED_BYTES });
      throw illisible();
    });
    p += 46 + zip.readUInt16LE(p + 28) + zip.readUInt16LE(p + 30) + zip.readUInt16LE(p + 32);
  }
  return fichiers;
}

const ENTITES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decoder = (texte: string) =>
  texte.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (tout, nom: string) =>
    nom.startsWith('#x') || nom.startsWith('#X')
      ? String.fromCodePoint(parseInt(nom.slice(2), 16))
      : nom.startsWith('#')
        ? String.fromCodePoint(Number(nom.slice(1)))
        : (ENTITES[nom] ?? tout),
  );

/** Le texte d'une partie du document (document.xml, un en-tête…) : le texte des « runs », lignes et tabulations. */
function texteXml(xml: string): string {
  // Une zone de texte est écrite deux fois (version moderne, et repli pour les vieux Word) : seulement la première.
  const sansRepli = xml.replace(/<mc:Fallback\b[\s\S]*?<\/mc:Fallback>/g, '');
  let texte = '';
  for (const [tout, contenu] of sansRepli.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:br\b[^>]*\/>|<w:cr\/>|<\/w:p>|<\/w:tr>/g)) {
    if (contenu !== undefined) texte += decoder(contenu);
    else if (tout === '<w:tab/>') texte += '\t';
    else texte += '\n';
  }
  return texte
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Le texte d'un .docx : le corps, puis les en-têtes et pieds de page s'ils en ont (souvent le nom et le contact d'un CV). */
export function texteDocx(fichier: Buffer): string {
  const parties = lireZip(fichier);
  const corps = parties.get('word/document.xml');
  if (!corps) throw illisible();
  const marges = [...parties.keys()]
    .filter((nom) => /^word\/(header|footer)\d*\.xml$/.test(nom))
    .sort()
    .map((nom) => texteXml(parties.get(nom)!().toString('utf8')))
    .filter((t, i, tous) => t && tous.indexOf(t) === i);
  const texte = texteXml(corps().toString('utf8'));
  return marges.length ? `${texte}\n\nEn-têtes et pieds de page :\n${marges.join('\n')}` : texte;
}
