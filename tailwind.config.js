/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        // M32R-inspired palette — the physical surface is near-black with
        // very subtle warm-grey highlights. The "panel" tones are slightly
        // lighter than the chassis so individual sections read as raised.
        chassis: {
          950: '#050608',  // outermost frame
          900: '#0b0d11',  // chassis
          850: '#13161c',  // panel base
          800: '#191d25',  // panel raised
          750: '#22272f',  // panel highlight
          700: '#2c323b',  // bevel
          600: '#3a4150',  // edge highlight
        },
        console: {
          950: '#0a0d12',
          900: '#0f141c',
          800: '#161c26',
          700: '#1f2734',
          600: '#2a3445',
          500: '#3a4659',
          400: '#5a6577',
          300: '#8993a6',
          200: '#b9c1d3',
          100: '#e2e6ef',
        },
        accent: {
          red: '#e63946',
          amber: '#f3a712',
          green: '#3ddc84',
          blue: '#3b82f6',
          cyan: '#22d3ee',
          violet: '#a78bfa',
        },
        // Hardware button face colors (matching what we see in the photo).
        hw: {
          face: '#1a1d22',     // black plastic button face
          faceUp: '#252830',   // hover/raised
          faceDown: '#0e1014', // pressed
          bevel: '#3a3f48',
          mute: '#9b1c24',     // saturated red for MUTE
          muteOn: '#e63946',
          solo: '#caa01e',     // amber/yellow for SOLO
          soloOn: '#f3a712',
          sel: '#dee1e6',      // white SEL button face
          selOn: '#7c8fa5',    // illuminated SEL
          talk: '#c44d3e',     // salmon-red talk buttons
          rec: '#9b1c24',
        },
        // Channel scribble strip colors — closer to the LCD glow tones from
        // the photo (Ch01..Ch08 visible: blue, orange, yellow, green, mauve, etc.)
        ch: {
          off: '#3a4659',
          rd: '#dc2626',
          gn: '#16a34a',
          ye: '#eab308',
          bl: '#2563eb',
          mg: '#c026d3',
          cy: '#0891b2',
          wh: '#f1f5f9',
        },
      },
      fontFamily: {
        sans: ['ui-sans-serif', 'system-ui', '-apple-system', 'Segoe UI', 'Roboto', 'sans-serif'],
        mono: ['ui-monospace', 'SF Mono', 'Menlo', 'monospace'],
        // Condensed sans for hardware labels — matches the typeface on the
        // physical M32R panel.
        label: ['Inter', 'ui-sans-serif', 'system-ui', 'sans-serif'],
      },
      boxShadow: {
        // A panel sitting on the chassis: subtle inner top highlight, dark bottom.
        panel: 'inset 0 1px 0 rgba(255,255,255,0.04), 0 1px 0 rgba(0,0,0,0.6), 0 2px 6px rgba(0,0,0,0.6)',
        button: 'inset 0 1px 0 rgba(255,255,255,0.06), 0 1px 0 rgba(0,0,0,0.6)',
        buttonOn: 'inset 0 1px 0 rgba(255,255,255,0.15), 0 0 6px currentColor',
        knob: 'inset 0 -2px 4px rgba(0,0,0,0.6), inset 0 2px 2px rgba(255,255,255,0.08), 0 2px 4px rgba(0,0,0,0.5)',
        screen: 'inset 0 0 0 1px #2a3445, inset 0 0 24px rgba(0,0,0,0.7)',
      },
    },
  },
  plugins: [],
};
