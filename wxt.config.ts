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
      name: 'Kafaah Web Parenting',
      short_name: 'Kafaah Parenting',
      description:
        'A privacy-focused browser protection extension with keyword, website, and content protection features.',
      version: '0.3.0',
      permissions: isFirefox
        ? ['storage', 'tabs', 'alarms', 'declarativeNetRequest']
        : ['storage', 'tabs', 'alarms', 'offscreen', 'declarativeNetRequest'],
      host_permissions: ['http://*/*', 'https://*/*'],
      web_accessible_resources: isFirefox
        ? (['blocked.html'] as unknown as Array<{ resources: string[]; matches: string[] }>)
        : [
            {
              resources: ['blocked.html'],
              matches: ['http://*/*', 'https://*/*'],
            },
          ],
      action: {
        default_title: 'Kafaah Web Parenting',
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
                strict_min_version: '113.0',
                data_collection_permissions: {
                  required: ['none'],
                },
              },
            },
          }
        : {}),
    };
  },
});
