// @ts-check
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';

export default defineConfig({
	site: 'https://nikiforovall.blog',
	base: '/claude-code-hub',
	devToolbar: { enabled: false },
	compressHTML: false,
	integrations: [
		starlight({
			title: 'Claude Code Hub',
			description: 'Your own command center for Claude Code. Run your sessions, watch your agents, and when a tool is missing, ask Claude to build it.',
			favicon: '/favicon.svg',
			logo: { src: './src/assets/logo.svg' },
			head: [
				{ tag: 'meta', attrs: { property: 'og:image', content: 'https://nikiforovall.blog/claude-code-hub/og.png' } },
				{ tag: 'meta', attrs: { name: 'twitter:image', content: 'https://nikiforovall.blog/claude-code-hub/og.png' } },
			],
			social: [{ icon: 'github', label: 'GitHub', href: 'https://github.com/NikiforovAll/claude-code-hub' }],
			editLink: { baseUrl: 'https://github.com/NikiforovAll/claude-code-hub/edit/main/website/' },
			customCss: ['./src/kit/kit.css'],
			components: {
				ThemeProvider: './src/components/ThemeProvider.astro',
				ThemeSelect: './src/components/ThemeSelect.astro',
			},
			sidebar: [
				{ label: 'Start here', items: [{ label: 'Getting started', slug: 'getting-started' }, { label: 'Architecture', slug: 'reference/architecture' }] },
				{ label: 'Guides', items: [{ label: 'Move between the tools', slug: 'guides/navigate' }, { label: 'Pick a project', slug: 'guides/projects' }, { label: 'Use more than one config dir', slug: 'guides/config-dirs' }, { label: 'Embedded terminal', slug: 'guides/terminal' }, { label: 'Lead a project from one session', slug: 'guides/project-leads' }, { label: 'Control the hub by voice', slug: 'guides/voice' },{ label: 'Make a custom color theme', slug: 'guides/themes' }, { label: 'Run the hub from the tray', slug: 'guides/tray' }] },
				{ label: 'Extensibility', items: [{ label: 'Choose a kind', slug: 'extensibility/overview' }, { label: 'Add-ons', slug: 'extensibility/add-ons' }, { label: 'Mods', slug: 'extensibility/mods' }, { label: 'Apps', slug: 'extensibility/new-app' }, { label: 'Skills', slug: 'extensibility/skills' }, { label: 'Change a built-in tool', slug: 'extensibility/fork' }, { label: 'Install and share', slug: 'extensibility/extensions' }, { label: 'Examples', items: [{ label: 'Second Opinion', slug: 'extensibility/examples/second-opinion' }, { label: 'Judgment Calls', slug: 'extensibility/examples/judgment-calls' }, { label: 'Hubsidian', slug: 'extensibility/examples/hubsidian' }, { label: 'Inspector', slug: 'extensibility/examples/inspector' }] }, { label: 'Reference', items: [{ label: 'The apps entry and the launch', slug: 'extensibility/reference/apps-entry' }, { label: 'The app manifest', slug: 'extensibility/reference/manifest' }, { label: 'The SDK', slug: 'extensibility/reference/sdk' }, { label: 'Connect to other tools', slug: 'extensibility/reference/connect' }, { label: 'The built-in tools', slug: 'extensibility/reference/built-in' }] }] },
				{ label: 'Reference', items: [{ label: 'Keyboard shortcuts', slug: 'reference/shortcuts' }, { label: 'CLI and configuration', slug: 'reference/configuration' }, { label: 'Security and the hub token', slug: 'reference/security' },{ label: 'Hub protocol v1', slug: 'reference/protocol' },{ label: 'Troubleshooting', slug: 'reference/troubleshooting' }] },
			],
		}),
	],
});
