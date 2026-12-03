import { createReleaseConfig } from '@imapps/release-config';

export default createReleaseConfig({
    prepareCmd:
        'bun scripts/update-versions.js ${nextRelease.version} && bun scripts/collect-release-notes.js ${nextRelease.version} ${lastRelease.gitTag}',
    assets: ['packages/*/package.json', 'packages/web/src/data/release-notes.json'],
});
