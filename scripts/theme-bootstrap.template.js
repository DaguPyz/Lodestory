/* Apply the bundled default while the application starts. */
(function () {
  var theme = /* DEFAULT_THEME */ {};
  var root = document.documentElement;
  root.dataset.uiTheme = theme.type;
  root.dataset.uiThemeId = theme.id;
  root.style.colorScheme = theme.type;
  root.style.backgroundColor = theme.background;
})();
