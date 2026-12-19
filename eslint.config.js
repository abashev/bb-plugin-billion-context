// ESLint flat config. Vendored shadcn components (components/ui, lib, hooks)
// stay as the bb registry ships them, so they are not linted.
import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist/", "node_modules/", "components/ui/", "lib/", "hooks/"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["app.tsx"],
    plugins: { "react-hooks": reactHooks },
    rules: reactHooks.configs.recommended.rules,
  },
);
