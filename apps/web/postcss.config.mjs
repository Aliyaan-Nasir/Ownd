// Tailwind runs only on stylesheets that use it (the landing's app/(site)/site.css); every other stylesheet passes through untouched.
const config = {
  plugins: {
    "@tailwindcss/postcss": {},
  },
};

export default config;
