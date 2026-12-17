import { defineConfig, type WxtViteConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  vite: () =>
    ({
      plugins: [tailwindcss()],
    }) as WxtViteConfig,
  manifest: ({ browser }) => {
    const isFirefox = browser === 'firefox';

    return {
      name: 'Kafaah Extrude Keyword',
      short_name: 'Kafaah Keyword',
      description:
        'Privacy-first local keyword and phrase protection across searches and webpage content.',
      version: '0.2.0',
      permissions: isFirefox ? ['storage', 'tabs'] : ['storage', 'tabs', 'offscreen'],
      host_permissions: ['http://*/*', 'https://*/*'],
      action: {
        default_title: 'Kafaah Extrude Keyword',
      },
      icons: {
        16: 'icons/icon-16.png',
        32: 'icons/icon-32.png',
        48: 'icons/icon-48.png',
        128: 'icons/icon-128.png',
      },
      ...(isFirefox
        ? {
            browser_specific_settings: {
              gecko: {
                id: 'kafaah-extrude-keyword@kafaah.local',
                strict_min_version: '109.0',
              },
            },
          }
        : {}),
    };
  },
});
