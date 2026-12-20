import solid from "eslint-plugin-solid";
import typescript from "typescript-eslint";

export default [
  {
    ignores: [
      "**/.output/**",
      "**/.output-faults/**",
      "**/.wxt/**",
      "bench/results/**",
      "**/test-results/**",
      "references/**",
    ],
  },
  {
    files: ["**/*.tsx"],
    languageOptions: { parser: typescript.parser },
    plugins: { solid },
    rules: {
      "solid/reactivity": "error",
      "solid/no-destructure": "error",
      "solid/components-return-once": "error",
      "solid/prefer-for": "error",
      "solid/no-react-specific-props": "error",
      "solid/no-react-deps": "error",
      "solid/no-innerhtml": "error",
    },
  },
];
