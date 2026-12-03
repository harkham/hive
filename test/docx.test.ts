// Teste la lecture du texte d'un fichier Word (.docx), sur des archives construites ici : aucun fichier réel.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import zlib from 'node:zlib';
import { texteDocx } from '../src/core/docx.ts';

/** Une archive zip minimale : chaque fichier compressé (deflate), ou stocké tel quel si son nom finit par « ! ». */
function zip(fichiers: Record<string, string>): Buffer {
  const locaux: Buffer[] = [];
  const central: Buffer[] = [];
  let decalage = 0;
  for (const [cle, contenu] of Object.entries(fichiers)) {
    const stocke = cle.endsWith('!');
    const nom = Buffer.from(stocke ? cle.slice(0, -1) : cle);
    const brut = Buffer.from(contenu);
    const donnees = stocke ? brut : zlib.deflateRawSync(brut);
    const commun = Buffer.alloc(26);
    commun.writeUInt16LE(20, 0);
    commun.writeUInt16LE(stocke ? 0 : 8, 4);
    commun.writeUInt32LE(zlib.crc32(brut), 10);
    commun.writeUInt32LE(donnees.length, 14);
    commun.writeUInt32LE(brut.length, 18);
    commun.writeUInt16LE(nom.length, 22);
    const local = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), commun, nom, donnees]);
    const entree = Buffer.alloc(46);
    entree.writeUInt32LE(0x02014b50, 0);
    commun.copy(entree, 6, 0, 26);
    entree.writeUInt32LE(decalage, 42);
    central.push(Buffer.concat([entree, nom]));
    locaux.push(local);
    decalage += local.length;
  }
  const repertoire = Buffer.concat(central);
  const fin = Buffer.alloc(22);
  fin.writeUInt32LE(0x06054b50, 0);
  fin.writeUInt16LE(central.length, 8);
  fin.writeUInt16LE(central.length, 10);
  fin.writeUInt32LE(repertoire.length, 12);
  fin.writeUInt32LE(decalage, 16);
  return Buffer.concat([...locaux, repertoire, fin]);
}

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const corps = (xml: string) => `<?xml version="1.0" encoding="UTF-8"?><w:document ${W}><w:body>${xml}</w:body></w:document>`;
const para = (...runs: string[]) => `<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr>${runs.join('')}</w:p>`;
const run = (texte: string) => `<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${texte}</w:t></w:r>`;

test('docx : paragraphes, tabulations, sauts de ligne, entités et tableau ; les en-têtes à la fin, sans doublon', () => {
  const fichier = zip({
    '[Content_Types].xml': '<Types/>',
    'word/document.xml': corps(
      para(run('Développeuse web')) +
        para(run('Profil :'), '<w:r><w:tab/></w:r>', run('TypeScript &amp; React &lt;full-stack&gt;'), '<w:r><w:br/></w:r>', run('Grenoble, l&#8217;Isère, caf&#xE9;')) +
        `<w:tbl><w:tr><w:tc>${para(run('2022–2026'))}</w:tc><w:tc>${para(run('Lead dev'))}</w:tc></w:tr></w:tbl>` +
        para('<w:r><w:br w:type="page"/></w:r>', run('Langues')),
    ),
    'word/header1.xml': `<w:hdr ${W}>${para(run('Camille Exemple — camille@exemple.fr'))}</w:hdr>`,
    'word/header2.xml': `<w:hdr ${W}>${para(run('Camille Exemple — camille@exemple.fr'))}</w:hdr>`,
    'word/footer1.xml': `<w:ftr ${W}>${para()}</w:ftr>`,
  });
  assert.equal(
    texteDocx(fichier),
    'Développeuse web\nProfil :\tTypeScript & React <full-stack>\nGrenoble, l’Isère, café\n2022–2026\nLead dev\n\nLangues\n\nEn-têtes et pieds de page :\nCamille Exemple — camille@exemple.fr',
  );
});

test('docx : une zone de texte écrite deux fois (version moderne et repli) ne sort qu’une fois ; un fichier stocké sans compression se lit aussi', () => {
  const zone = (texte: string) =>
    `<w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:txbxContent>${para(run(texte))}</w:txbxContent></mc:Choice>` +
    `<mc:Fallback><w:pict><v:textbox><w:txbxContent>${para(run(texte))}</w:txbxContent></v:textbox></w:pict></mc:Fallback></mc:AlternateContent></w:r>`;
  const fichier = zip({ 'word/document.xml!': corps(`<w:p>${zone('Contact : 06 00 00 00 00')}</w:p>`) });
  assert.equal(texteDocx(fichier), 'Contact : 06 00 00 00 00');
});

test('docx : une archive invalide, ou sans document, est refusée avec un message clair', () => {
  assert.throws(() => texteDocx(Buffer.from('PK pas une vraie archive')), /Fichier Word illisible/);
  assert.throws(() => texteDocx(zip({ 'autre.xml': '<x/>' })), /Fichier Word illisible/);
});
