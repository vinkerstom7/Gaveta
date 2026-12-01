const GROUPS = [
  { id: 'midia', label: 'Mídia' },
  { id: 'minecraft', label: 'Minecraft' },
  { id: 'arquivos', label: 'Arquivos' }
];

const CATEGORIES = [
  { id: 'imagens', label: 'Imagens', group: 'midia', exts: 'jpg jpeg jfif png gif webp avif heic heif bmp tif tiff ico svg arw dng cr2 cr3 nef raf orf rw2' },
  { id: 'videos', label: 'Vídeos', group: 'midia', exts: 'mp4 mov mkv avi webm m4v wmv flv mts m2ts 3gp' },
  { id: 'audios', label: 'Áudios', group: 'midia', exts: 'mp3 wav ogg flac m4a aac opus wma mid midi' },
  { id: 'addons', label: 'Addons', group: 'minecraft', exts: 'mcaddon mcpack mcworld mctemplate' },
  { id: 'schematics', label: 'Schematics', group: 'minecraft', exts: 'schem schematic litematic mcstructure nbt bp' },
  { id: 'mods', label: 'Mods', group: 'minecraft', exts: 'jar' },
  { id: 'compactados', label: 'Compactados', group: 'arquivos', exts: 'zip rar 7z tar gz tgz bz2 xz zst' },
  { id: 'pastas', label: 'Pastas', group: 'arquivos', exts: '' },
  { id: 'documentos', label: 'Documentos', group: 'arquivos', exts: 'pdf doc docx odt rtf txt md xls xlsx ods csv ppt pptx odp epub' },
  { id: 'design', label: 'Design', group: 'arquivos', exts: 'psd psb ai eps fig xd sketch aseprite ase kra blend bbmodel afdesign afphoto procreate cube xmp lrtemplate' },
  { id: 'codigo', label: 'Código', group: 'arquivos', exts: 'json js mjs ts py html css xml yml yaml cs java lua bat ps1 sh' },
  { id: 'fontes', label: 'Fontes', group: 'arquivos', exts: 'ttf otf woff woff2' },
  { id: 'programas', label: 'Programas', group: 'arquivos', exts: 'exe msi msix msixbundle appx appxbundle' },
  { id: 'outros', label: 'Outros', group: 'arquivos', exts: '' }
];

const BY_EXT = new Map();
for (const c of CATEGORIES) for (const e of c.exts.split(' ').filter(Boolean)) BY_EXT.set(e, c.id);

const PREVIEW = {
  image: new Set('jpg jpeg jfif png gif webp avif bmp ico svg'.split(' ')),
  video: new Set('mp4 webm mov m4v ogv'.split(' ')),
  audio: new Set('mp3 wav ogg flac m4a aac opus'.split(' '))
};

function classify(ext, isDir) {
  if (isDir) return 'pastas';
  return BY_EXT.get(ext) || 'outros';
}

function previewKind(ext) {
  for (const [kind, set] of Object.entries(PREVIEW)) if (set.has(ext)) return kind;
  return null;
}

module.exports = {
  GROUPS,
  CATEGORIES: CATEGORIES.map(({ id, label, group }) => ({ id, label, group })),
  classify,
  previewKind
};
