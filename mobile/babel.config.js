// Used by Metro and by jest-expo (babel-jest).
module.exports = function (api) {
  api.cache(true);
  return { presets: ['babel-preset-expo'] };
};
