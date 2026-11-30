/** @type {import('tailwindcss').Config} */
// TrustTrip admin: the same lavender-glass design system as the mobile app.
// `brand` is the app's purple (#6957F5) and `slate` is remapped to lavender-tinted greys, so every
// existing page picks up the theme (light and dark) without changing its markup.
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        brand: {
          50: '#F3F1FF',
          100: '#E9E7FF',
          200: '#D6D1FF',
          300: '#B8AEFF',
          400: '#8E80FF',
          500: '#7B6BFF',
          600: '#6957F5',
          700: '#5145CD',
          800: '#4237A6',
          900: '#362E84',
          950: '#211A55',
        },
        sky2: {
          400: '#7FA6F3',
          500: '#5B8DEF',
          600: '#4A78DA',
        },
        slate: {
          50: '#F6F6FC',
          100: '#EFEEFA',
          200: '#E4E2F3',
          300: '#CBC8E3',
          400: '#9895B5',
          500: '#6E6B8D',
          600: '#55526F',
          700: '#3D3A57',
          800: '#29264A',
          900: '#1B1840',
          950: '#110E2C',
        },
        navy: {
          800: '#1E1A45',
          850: '#16133A',
          900: '#110E2C',
          950: '#0C0A22',
        },
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'sans-serif'],
      },
      borderRadius: {
        xl: '0.875rem',
        '2xl': '1.25rem',
        '3xl': '1.75rem',
      },
      boxShadow: {
        sm: '0 4px 14px -6px rgba(75, 63, 201, 0.12)',
        DEFAULT: '0 6px 18px -8px rgba(75, 63, 201, 0.16)',
        md: '0 12px 28px -12px rgba(75, 63, 201, 0.22)',
        lg: '0 18px 40px -16px rgba(75, 63, 201, 0.26)',
        xl: '0 24px 56px -20px rgba(75, 63, 201, 0.30)',
        subtle: '0 4px 14px -6px rgba(75, 63, 201, 0.12)',
        card: '0 10px 30px -14px rgba(75, 63, 201, 0.18)',
        elevated: '0 18px 44px -18px rgba(75, 63, 201, 0.28)',
        glow: '0 10px 26px -8px rgba(105, 87, 245, 0.55)',
      },
      backgroundImage: {
        'brand-gradient': 'linear-gradient(135deg, #6957F5 0%, #5B8DEF 100%)',
      },
    },
  },
  plugins: [],
}
