import { App } from "./app/App.js";

const root = document.getElementById("app");
if (root) {
  void new App(root).start();
}
