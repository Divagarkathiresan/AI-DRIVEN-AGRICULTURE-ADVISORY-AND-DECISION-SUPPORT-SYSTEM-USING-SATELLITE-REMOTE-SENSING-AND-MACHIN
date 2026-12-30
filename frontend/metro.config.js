const path = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');

// The app uses a Stack and Lucide icons, so omit Expo Router's Android native-tab font.
process.env.EXPO_ROUTER_DISABLE_NATIVE_TABS_MD ??= '1';

const config = getDefaultConfig(__dirname);

config.resolver.resolveRequest = (context, moduleName, platform) => {
  // Keep Zod classic and its default English errors without bundling its locale barrel.
  if (/^\.\.\/locales\/index\.(?:js|cjs)$/.test(moduleName) &&
      /[\\/]node_modules[\\/]zod[\\/]v4[\\/]/.test(context.originModulePath)) {
    return { type: 'sourceFile', filePath: path.join(__dirname, 'src/utils/zod-locales.ts') };
  }
  return context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
