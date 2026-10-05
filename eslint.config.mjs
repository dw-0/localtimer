import nx from "@nx/eslint-plugin";
import angular from "angular-eslint";
import tseslint from "typescript-eslint";

const ignoreFiles = [
  "**/*.spec.ts",
  "**/*.spec.tsx",
  "**/*.spec.js",
  "**/*.spec.jsx",
];

const ignoreDirs = [
  "**/dist",
  "**/out-tsc",
  "**/target",
  "**/node_modules/**",
  "**/.angular/**",
  "**/.scratch/**",
  // Vendored Helm code: ui-helm's lint target is nx:noop by design.
  "libs/frontend/spartan-ui/**",
];

export default [
  ...nx.configs["flat/base"],
  ...nx.configs["flat/typescript"],
  ...nx.configs["flat/javascript"],

  {
    ignores: [...ignoreFiles, ...ignoreDirs],
  },

  {
    files: ["**/*.ts", "**/*.tsx"],
    languageOptions: {
      parserOptions: {
        projectService: {
          allowDefaultProject: ["*.config.ts", "*.config.mjs"],
        },
      },
    },
    // prefer-optional-chain needs type info, only available for project TS files.
    rules: { "@typescript-eslint/prefer-optional-chain": "warn" },
  },

  // @see — https://typescript-eslint.io/users/configs#recommended-type-checked
  ...tseslint.configs.recommendedTypeChecked.map((config) => ({
    ...config,
    files: ["**/*.ts", "**/*.tsx"],
  })),

  // @see — https://typescript-eslint.io/users/configs#stylistic-type-checked
  ...tseslint.configs.stylisticTypeChecked.map((config) => ({
    ...config,
    files: ["**/*.ts", "**/*.tsx"],
  })),

  ...angular.configs.tsRecommended.map((config) => ({
    ...config,
    files: ["**/*.ts"],
  })),

  ...angular.configs.templateRecommended.map((config) => ({
    ...config,
    files: ["**/*.html"],
  })),

  ...angular.configs.templateAccessibility.map((config) => ({
    ...config,
    files: ["**/*.html"],
  })),

  {
    files: ["**/*.ts", "**/*.tsx", "**/*.js", "**/*.jsx"],
    rules: {
      "@nx/enforce-module-boundaries": [
        "error",
        {
          enforceBuildableLibDependency: true,
          allow: ["^.*/eslint(\\.base)?\\.config\\.[cm]?[jt]s$"],
          // spartan-ui = copied Helm components (type:ui), self-contained.
          depConstraints: [
            {
              sourceTag: "type:ui",
              onlyDependOnLibsWithTags: ["type:ui"],
            },
            {
              // App shell composes the spartan lib.
              sourceTag: "type:app",
              onlyDependOnLibsWithTags: ["type:ui"],
            },
          ],
        },
      ],

      "@typescript-eslint/no-non-null-assertion": "off",
      "@typescript-eslint/no-unused-vars": [
        "warn",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
          destructuredArrayIgnorePattern: "^_",
          ignoreRestSiblings: true,
        },
      ],

      "linebreak-style": ["error", "unix"],
    },
  },
];
