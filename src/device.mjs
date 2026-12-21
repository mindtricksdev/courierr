// What a device is called in messages. A TV's app often gives its model number (55PUS6501/12) and Jellyfin has no brand
// next to it, so the brand is read from the number; one that isn't known is just "TV". The name given to a device in
// Jellyfin (Dashboard → Devices) always wins.

const MODELS = [
  [/^\d{2}(P[UFHM][A-Z]|OLED(?=\d{3}))\d/i, 'Philips TV'], // 55PUS6501/12, 65OLED806/12
  [/^(OLED\d{2}|\d{2}(NANO|QNED|U[A-Z]|S[KM]|L[A-Z])\d)/i, 'LG TV'], // OLED55C1, 55UM7100, 65NANO80
  [/^[UQK][EN]\d{2}/i, 'Samsung TV'], // UE55TU7000, QN65Q80
  [/^(BRAVIA|(XR|KDL?|K)-\d{2})/i, 'Sony TV'], // BRAVIA 4K UR2, KD-55X85J
  [/^AFT[A-Z0-9]+$/, 'Fire TV'], // AFTMM
];

// One word of capitals and at least two digits: a model number, not a name someone chose
const CODE = /^(?=(.*\d){2})[A-Z0-9][A-Z0-9/_.-]{3,}$/;
const TV_APP = /\bTV\b|web\s?OS|tizen/i;

/** `name` as Jellyfin has it, `client` its app, `custom`: named by hand in Jellyfin (kept as it is). */
export function deviceName(name, client = '', custom = false) {
  const said = String(name ?? '').trim();
  if (custom) return said;
  const brand = MODELS.find(([model]) => model.test(said))?.[1];
  if (brand) return brand;
  if (CODE.test(said) && TV_APP.test(client)) return 'TV';
  // Some apps send their spaces as plus signs ("Pixel+11")
  return said.replace(/\+/g, ' ');
}

/** "on Living Room TV", "on a TV", or '' without a device. */
export const onDevice = (device) => (device ? `on ${device === 'TV' ? 'a TV' : device}` : '');
