// Expo's defaults, plus one name for the SDK's conformance build (packages/react-native/
// dist-conformance, made by its `build`), which only the SDK Core conformance screen imports.
const path = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);
const conformanceBuild = path.resolve(
  __dirname,
  "../../packages/react-native/dist-conformance/index.js",
);
const resolveRequest = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, name, platform) =>
  name === "@formbricks/react-native-conformance"
    ? { type: "sourceFile", filePath: conformanceBuild }
    : (resolveRequest ?? context.resolveRequest)(context, name, platform);

module.exports = config;
