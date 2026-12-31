export const DEFAULTS = {
  spoken: 'auto',
  target: 'bg',        // '' = no translation
  showOriginal: false,
  keepPrevious: false,
  model: 'base',
  fontSize: 28,
};

// Languages that Whisper hears and Chrome's Translator can translate.
export const LANGUAGES = {
  ar: 'Arabic', bg: 'Bulgarian', bn: 'Bengali', zh: 'Chinese', hr: 'Croatian', cs: 'Czech', da: 'Danish',
  nl: 'Dutch', en: 'English', fi: 'Finnish', fr: 'French', de: 'German', el: 'Greek', he: 'Hebrew',
  hi: 'Hindi', hu: 'Hungarian', id: 'Indonesian', it: 'Italian', ja: 'Japanese', kn: 'Kannada',
  ko: 'Korean', lt: 'Lithuanian', mr: 'Marathi', no: 'Norwegian', pl: 'Polish', pt: 'Portuguese',
  ro: 'Romanian', ru: 'Russian', sk: 'Slovak', sl: 'Slovenian', es: 'Spanish', sv: 'Swedish',
  ta: 'Tamil', te: 'Telugu', th: 'Thai', tr: 'Turkish', uk: 'Ukrainian', vi: 'Vietnamese',
};

export const languageName = (code) => LANGUAGES[code] ?? code;
