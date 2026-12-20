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
    // Solid logic also lives in plain .ts (the chat store); rules are listed
    // one by one so a preset can never quietly lower one to a warning.
    files: ["**/*.tsx", "apps/extension/src/**/*.ts"],
    languageOptions: { parser: typescript.parser },
    plugins: { solid },
    settings: { solid: { version: 2 } },
    rules: {
      "solid/reactivity": "error",
      "solid/no-destructure": "error",
      "solid/components-return-once": "error",
      "solid/prefer-for": "error",
      "solid/no-react-specific-props": "error",
      "solid/no-react-deps": "error",
      "solid/no-innerhtml": "error",
      "solid/removed-api": "error",
      "solid/no-single-arg-create-effect": "error",
      "solid/no-store-mutation-outside-setter": "error",
      "solid/no-write-in-pure-computation": "error",
      "solid/no-accessor-as-prop": "error",
    },
  },
];
