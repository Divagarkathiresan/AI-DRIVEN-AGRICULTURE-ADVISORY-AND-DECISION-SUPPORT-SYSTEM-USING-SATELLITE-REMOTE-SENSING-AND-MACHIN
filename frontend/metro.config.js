const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

// Ignore the temporary dependency backup created while replacing iCloud-delayed
// packages. Metro otherwise scans it as source code during startup.
config.resolver.blockList = [/node_modules\.icloud-backup-20261214\/.*$/];

module.exports = config;
