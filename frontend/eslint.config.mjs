import eslintConfig from "eslint-config-next/core-web-vitals";

// The README screenshot suite runs its own dev server with an isolated
// distDir (.next-capture); keep its generated chunks out of lint.
const ignores = {
    ignores: [".next/**", ".next-capture/**", "node_modules/**"],
};

export default Array.isArray(eslintConfig)
    ? [ignores, ...eslintConfig]
    : [ignores, eslintConfig];