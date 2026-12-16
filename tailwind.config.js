module.exports = {
  content: ["./index.html", "./events.html", "./js/**/*.js"],
  safelist: [
    {
      pattern:
        /^(bg|border|text|ring)-(orange|emerald|lime|sky|blue|purple|rose|amber)-(50|100|200|400|500|600|700|800|900|950)$/,
    },
    {
      pattern: /^bg-(orange|emerald|lime|sky|blue|purple|rose|amber)-50\/50$/,
    },
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: ["system-ui", "-apple-system", "BlinkMacSystemFont", "Segoe UI", "sans-serif"],
        outfit: ["system-ui", "-apple-system", "BlinkMacSystemFont", "Segoe UI", "sans-serif"],
      },
      scale: { 85: "0.85" },
      backdropBlur: { xs: "2px" },
      boxShadow: { xs: "0 1px 2px 0 rgb(0 0 0 / 0.05)" },
    },
  },
  plugins: [],
};
