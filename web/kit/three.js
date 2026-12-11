/**
 * three.js and its OrbitControls, which `vite.config.ts` bundles into one plain script that sets `THREE`.
 * As the modules they are, a sign-in in front of Pagefellow wouldn't let an explainer import them (its frame has an origin of its own).
 */
export * from "three";
export { OrbitControls } from "three/addons/controls/OrbitControls.js";
