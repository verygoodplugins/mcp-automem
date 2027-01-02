# Changelog

All notable changes to this project will be documented in this file.

## [0.22.0](https://github.com/verygoodplugins/mcp-automem/compare/mcp-automem-v0.21.0...mcp-automem-v0.22.0) (2027-01-02)


### Features

* **mcp:** link existing memories in store_memory ([#440](https://github.com/verygoodplugins/mcp-automem/issues/440)) ([ff9e15b](https://github.com/verygoodplugins/mcp-automem/commit/ff9e15b937154d468bb2eb315cba134a429c3c80))


### Bug Fixes

* **install:** explain degraded health when both databases are connected ([#445](https://github.com/verygoodplugins/mcp-automem/issues/445)) ([c9c0567](https://github.com/verygoodplugins/mcp-automem/commit/c9c056792e29f6d93aa39d45d3823e8592c6633a))
* **install:** pin unattended AutoMem launches to the installer release ([#442](https://github.com/verygoodplugins/mcp-automem/issues/442)) ([b8a2f3b](https://github.com/verygoodplugins/mcp-automem/commit/b8a2f3ba098ede27cc7f7b39be399ddcae7d9b67))
* **install:** use the lighter embedding model for new local installs ([#444](https://github.com/verygoodplugins/mcp-automem/issues/444)) ([1f29628](https://github.com/verygoodplugins/mcp-automem/commit/1f29628f77de902d6ef8176d7290f8c408f46f60))
* **policy:** link explicit relationships when storing memories across clients ([#443](https://github.com/verygoodplugins/mcp-automem/issues/443)) ([94c275f](https://github.com/verygoodplugins/mcp-automem/commit/94c275f0f639470bee774beba442eafa4b336273))

## [0.21.0](https://github.com/verygoodplugins/mcp-automem/compare/mcp-automem-v0.20.0...mcp-automem-v0.21.0) (2026-12-30)


### Features

* **installer:** offer a Claude connector link after an OAuth install ([#414](https://github.com/verygoodplugins/mcp-automem/issues/414)) ([3bd3a07](https://github.com/verygoodplugins/mcp-automem/commit/3bd3a07c9c6745179e69f910302f07cd518ad7f9))


### Bug Fixes

* **hermes:** install memory rules in SOUL.md ([#426](https://github.com/verygoodplugins/mcp-automem/issues/426)) ([ed596d4](https://github.com/verygoodplugins/mcp-automem/commit/ed596d44d4626f2065d70251e818db8581d005b0))
* **hermes:** use Hermes' mcp__automem__ tool prefix ([#425](https://github.com/verygoodplugins/mcp-automem/issues/425)) ([a4339ac](https://github.com/verygoodplugins/mcp-automem/commit/a4339ac4a8b8bdd2a2b8b1b9b63b38970715dfb8))
* **installer:** ask nothing with --yes, and set up only installed tools ([#423](https://github.com/verygoodplugins/mcp-automem/issues/423)) ([b6c908e](https://github.com/verygoodplugins/mcp-automem/commit/b6c908e524a96477113355df00fcd17d6d09ac95))
* **installer:** look for a claude.ai connector before the plugin hides it ([#416](https://github.com/verygoodplugins/mcp-automem/issues/416)) ([123ae76](https://github.com/verygoodplugins/mcp-automem/commit/123ae76612ca5556e4eac1b89a077fbfc20b80ab))
* **installer:** name the Grok Build desktop app and the Grok Build CLI apart ([#438](https://github.com/verygoodplugins/mcp-automem/issues/438)) ([4caa262](https://github.com/verygoodplugins/mcp-automem/commit/4caa26251cc868f990b24151eb4b69ce4dadde08))
* **installer:** say when Cursor also has AutoMem (remote) from a marketplace ([#434](https://github.com/verygoodplugins/mcp-automem/issues/434)) ([fb60da9](https://github.com/verygoodplugins/mcp-automem/commit/fb60da99f05ea9e0f8959d653ab291a8644b1cc2))
* **installer:** send Grok Bot users to the guide instead of an untested route ([#435](https://github.com/verygoodplugins/mcp-automem/issues/435)) ([172023d](https://github.com/verygoodplugins/mcp-automem/commit/172023d5d7bb92078c5ccf8850530ebc14bf2dcd))
* **installer:** stop promising that the Claude Code plugin updates itself ([#411](https://github.com/verygoodplugins/mcp-automem/issues/411)) ([b3f78e5](https://github.com/verygoodplugins/mcp-automem/commit/b3f78e5ffe56334879a7dd013aa921a46ba99483))
* mark Cursor remote MCP URL required and document Grok Bot OAuth ([#431](https://github.com/verygoodplugins/mcp-automem/issues/431)) ([5dcf244](https://github.com/verygoodplugins/mcp-automem/commit/5dcf244f967758ebabffaf8cc50bd4c1b9283637))
* **plugin:** emit Cursor manifests that match official schemas ([#429](https://github.com/verygoodplugins/mcp-automem/issues/429)) ([f01bf12](https://github.com/verygoodplugins/mcp-automem/commit/f01bf120545f2fa214a833ef8309367b51dd00ce))
* **plugin:** give automem-remote a Grok manifest with no server ([#432](https://github.com/verygoodplugins/mcp-automem/issues/432)) ([d8ebc44](https://github.com/verygoodplugins/mcp-automem/commit/d8ebc4466a73b1dc1a87e52ae9764a678e1c1cea))
* **plugin:** split Cursor marketplace installs into local and remote plugins ([#424](https://github.com/verygoodplugins/mcp-automem/issues/424)) ([0ca984e](https://github.com/verygoodplugins/mcp-automem/commit/0ca984e62df84248ef71a31d2a3efcacddaaa9cd))

## [0.20.0](https://github.com/verygoodplugins/mcp-automem/compare/mcp-automem-v0.19.3...mcp-automem-v0.20.0) (2026-12-26)


### Features

* add a keyless check of what AUTOMEM_API_URL points at ([846e8eb](https://github.com/verygoodplugins/mcp-automem/commit/846e8ebe2496872860f362e8ddbb7103bfadef84))
* add listing links and icons to the plugins and generate their manifests ([7794627](https://github.com/verygoodplugins/mcp-automem/commit/7794627b7a1caf05dc5e38fbf2d17a887e1c40d6))
* **claude-code:** add the automem-remote plugin for OAuth and header connections ([4dab21c](https://github.com/verygoodplugins/mcp-automem/commit/4dab21cff1311b1f7c16dfc3f07147c0b3f752b9))
* **claude-code:** add the memory skill and slash commands to automem-remote ([4b0614a](https://github.com/verygoodplugins/mcp-automem/commit/4b0614a4a9ab7b7edcfd3fbfb86f32e4d0fc0f8d))
* **copilot:** register the AutoMem server and connect to an MCP bridge ([7ba2d6f](https://github.com/verygoodplugins/mcp-automem/commit/7ba2d6f1e1b9e1995a7f804d6a1ce1c49dd36638))
* **cursor:** let one plugin entry connect to a local server or an MCP bridge ([82516a0](https://github.com/verygoodplugins/mcp-automem/commit/82516a08ab0cc4ab9f2662c01e3879a787c0a04b))
* **extension:** add a privacy link and make the registry header optional for /mcp ([82568a8](https://github.com/verygoodplugins/mcp-automem/commit/82568a8059935c46622fe147fbd09c528aef779d))
* **hermes:** connect Hermes to an MCP bridge ([723da2c](https://github.com/verygoodplugins/mcp-automem/commit/723da2c6b4c2fa0ee34406642f697072fde9be61))
* **install:** default the guided installer to a local Docker install ([#308](https://github.com/verygoodplugins/mcp-automem/issues/308)) ([086decd](https://github.com/verygoodplugins/mcp-automem/commit/086decdd700c59880cce1dc966e14e28b24cb0ab))
* **install:** deliver the plugin API key and pre-approve memory tools ([#316](https://github.com/verygoodplugins/mcp-automem/issues/316)) ([4acc1c1](https://github.com/verygoodplugins/mcp-automem/commit/4acc1c13bf10784995c0f2dcdebed5190e9ec0c1))
* **installer:** offer an MCP bridge in the guided install ([7e680cc](https://github.com/verygoodplugins/mcp-automem/commit/7e680cc0b02e47836cb8e4ce9e7b5203a5afdd04))
* let a host mark the API URL as required and keep a saved key with its saved URL ([c0a51ba](https://github.com/verygoodplugins/mcp-automem/commit/c0a51ba51d0e329a593791467bb2862c5681d14e))
* make memory guidance fit any connection and stop pre-approving delete_memory ([f262259](https://github.com/verygoodplugins/mcp-automem/commit/f2622598c6a7695953f3f7cca53bfef2a22e3c41))
* package the skill and listing for Codex, ChatGPT desktop and Grok Build ([79fa267](https://github.com/verygoodplugins/mcp-automem/commit/79fa2679ae22ae6bb47e55887c52813d7f38be65))


### Bug Fixes

* bound the look at the host by one timeout ([3711897](https://github.com/verygoodplugins/mcp-automem/commit/3711897ddfcb9c984627a78a41ef634f49160ee4))
* change no host config halfway and name the AutoMem servers that stay ([93bf3b1](https://github.com/verygoodplugins/mcp-automem/commit/93bf3b1b0ee1c7044f90e51a900306025bc36a7e))
* **claude-code:** approve no deletion beside a remote server named memory ([570d121](https://github.com/verygoodplugins/mcp-automem/commit/570d12132bc940592cc55e0522457b880fdb67f7))
* **claude-code:** never let an old bridge read the new token ([c0ed7b7](https://github.com/verygoodplugins/mcp-automem/commit/c0ed7b7d5e3024ed5fe380b7967c07adf65d14b5))
* **claude-code:** take the approval of deletion away before a bridge is connected ([6328524](https://github.com/verygoodplugins/mcp-automem/commit/63285246b89e4a69321e6eaac83bd078da993b1c))
* **codex:** keep a remote server and the settings of the user on a repeated run ([16f4fe0](https://github.com/verygoodplugins/mcp-automem/commit/16f4fe0a6997dacc53074ad1df1ae8921ce6f7be))
* **codex:** make uninstall find a renamed entry and the key beside it ([93ec3f6](https://github.com/verygoodplugins/mcp-automem/commit/93ec3f67e5292a3248b1da56f7463b6e65f0acf7))
* **cursor:** keep a remote server and refuse a second one on a repeated run ([1fdda58](https://github.com/verygoodplugins/mcp-automem/commit/1fdda583beec298356fa7daf8d0ce2cd79f01fa6))
* **cursor:** keep project files that the installer did not write ([73583a1](https://github.com/verygoodplugins/mcp-automem/commit/73583a17fe0692357e7ad97bfd737ea966136ae1))
* **cursor:** mind the project's servers when the bridge entry is kept ([381cf47](https://github.com/verygoodplugins/mcp-automem/commit/381cf47bad537688ad4031e56fa8979193c713d3))
* **cursor:** use the saved connection when Claude Code brings its own plugin copy ([68626fc](https://github.com/verygoodplugins/mcp-automem/commit/68626fc2a937420a97692a4b135bc9064e866895))
* **extension:** say local servers need an API key too ([#335](https://github.com/verygoodplugins/mcp-automem/issues/335)) ([77703b1](https://github.com/verygoodplugins/mcp-automem/commit/77703b1349e80644c33ebbfa4e3ab58419b00f7d))
* **grok:** keep a remote server and the settings of the user on a repeated run ([1943583](https://github.com/verygoodplugins/mcp-automem/commit/19435835269167d58205bcbbf767c36bacb8bd24))
* **hermes:** save a new API key beside a kept bridge connection ([5387223](https://github.com/verygoodplugins/mcp-automem/commit/5387223ccb576f8a3199bb8de924fdef74530ff5))
* ignore an unexpanded ${VAR} placeholder in the API URL and key ([ce7ef60](https://github.com/verygoodplugins/mcp-automem/commit/ce7ef60f0e097eeeec8f5c2c1526c3bd8d2e87ba))
* **install:** accept only an AutoMem answer as a working recall ([06d969c](https://github.com/verygoodplugins/mcp-automem/commit/06d969c0d47d4a129b5cface998205da3dc98b68))
* **install:** check the endpoint and key before the plan is shown ([76dba62](https://github.com/verygoodplugins/mcp-automem/commit/76dba62f9ef670f25e8c594d3b3132909d5b96c6))
* **installer:** end every setup with only the steps that finish it ([#410](https://github.com/verygoodplugins/mcp-automem/issues/410)) ([a13b6ce](https://github.com/verygoodplugins/mcp-automem/commit/a13b6ce3db04223901e2f51edd37e59d1450bb96))
* **installer:** keep the API key and the project folder out of the claude command ([c6d63b8](https://github.com/verygoodplugins/mcp-automem/commit/c6d63b8ebfbbe9ee2034c9b42c0292c843e71aaf))
* **installer:** leave one AutoMem server in Claude Code after a local install ([917bcc6](https://github.com/verygoodplugins/mcp-automem/commit/917bcc68d412e79557980ae7c55d96a1d4876fad))
* **installer:** print commands that finish a tool in the mode of the run ([6334085](https://github.com/verygoodplugins/mcp-automem/commit/6334085adc10e749bea049cebe7d9f08ee57a19f))
* **install:** mask more secret shapes in server log excerpts ([#318](https://github.com/verygoodplugins/mcp-automem/issues/318)) ([9cc688f](https://github.com/verygoodplugins/mcp-automem/commit/9cc688fa0e1770c2f212e61755f4e30fa097cdb6))
* **install:** wait up to five minutes for the local server and fail fast when the API crashes ([#317](https://github.com/verygoodplugins/mcp-automem/issues/317)) ([bedc92a](https://github.com/verygoodplugins/mcp-automem/commit/bedc92abd10bd7ea00a7998159c692bf3b8eb4cb))
* keep the API key away from an MCP bridge or a server with no token ([99ad132](https://github.com/verygoodplugins/mcp-automem/commit/99ad132bbeef10a35f31d3e1de7c2125197aee3d))
* **openclaw:** never rewrite a config file that cannot be read ([ed49b2e](https://github.com/verygoodplugins/mcp-automem/commit/ed49b2ee6cebc7a8d1e8cb5cb5fa803b33a8cd58))
* **openclaw:** stage env.js in the lean plugin package ([#330](https://github.com/verygoodplugins/mcp-automem/issues/330)) ([c82d27f](https://github.com/verygoodplugins/mcp-automem/commit/c82d27f5be9d67110cc22e973bfa61a7235ed97f))
* spot an open bridge that spreads its answer over lines ([f6cc786](https://github.com/verygoodplugins/mcp-automem/commit/f6cc78604dd91617a50e104c0ee828d3d1667119))
* **uninstall:** leave no key or bridge connection behind without a word ([50e3f1f](https://github.com/verygoodplugins/mcp-automem/commit/50e3f1ff4e5ec78b7bfc613b16504442fc441aa1))

## [0.19.3](https://github.com/verygoodplugins/mcp-automem/compare/mcp-automem-v0.19.2...mcp-automem-v0.19.3) (2026-11-08)


### Bug Fixes

* **codex:** wait for memory before welcome ([#305](https://github.com/verygoodplugins/mcp-automem/issues/305)) ([d0e1f54](https://github.com/verygoodplugins/mcp-automem/commit/d0e1f54ad99e38448d970d26392044a4405a8805))

## [0.19.2](https://github.com/verygoodplugins/mcp-automem/compare/mcp-automem-v0.19.1...mcp-automem-v0.19.2) (2026-11-08)


### Bug Fixes

* **install:** recover from Docker port collisions ([#303](https://github.com/verygoodplugins/mcp-automem/issues/303)) ([b455c87](https://github.com/verygoodplugins/mcp-automem/commit/b455c8772631f2240ce8f1d40beebc092fefc3ce))

## [0.19.1](https://github.com/verygoodplugins/mcp-automem/compare/mcp-automem-v0.19.0...mcp-automem-v0.19.1) (2026-11-07)


### Bug Fixes

* **install:** detect Docker APIs on remapped ports ([#301](https://github.com/verygoodplugins/mcp-automem/issues/301)) ([da9e9ba](https://github.com/verygoodplugins/mcp-automem/commit/da9e9ba0f5d39c5a848988c4d7f224ea6be31acb))

## [0.19.0](https://github.com/verygoodplugins/mcp-automem/compare/mcp-automem-v0.18.0...mcp-automem-v0.19.0) (2026-11-07)


### Features

* **install:** streamline setup and welcome assistants ([#300](https://github.com/verygoodplugins/mcp-automem/issues/300)) ([1ee1663](https://github.com/verygoodplugins/mcp-automem/commit/1ee16634899cf60e0fb87dec895ab5995bf3bdd0))


### Bug Fixes

* **install:** run CLI subcommands via [@latest](https://github.com/latest) ([#298](https://github.com/verygoodplugins/mcp-automem/issues/298)) ([7aa4bf1](https://github.com/verygoodplugins/mcp-automem/commit/7aa4bf1b3049506a3241f65db7373d7e50e7a7ed))

## [0.18.0](https://github.com/verygoodplugins/mcp-automem/compare/mcp-automem-v0.17.0...mcp-automem-v0.18.0) (2026-11-04)


### Features

* **install:** --cursor-mode plugin|files and Cursor plugin orchestration ([#296](https://github.com/verygoodplugins/mcp-automem/issues/296)) ([e36da3c](https://github.com/verygoodplugins/mcp-automem/commit/e36da3c1eeb25f426c962272012a4cb71546c82f))
* **plugin:** cursor-native hooks, plugin-scope rule, manifest parity ([#292](https://github.com/verygoodplugins/mcp-automem/issues/292)) ([73731ea](https://github.com/verygoodplugins/mcp-automem/commit/73731eaa26ecfdf091e825aa323452e8868d0179))


### Bug Fixes

* **desktop:** verify clean bundles throughout releases ([#279](https://github.com/verygoodplugins/mcp-automem/issues/279)) ([5472c09](https://github.com/verygoodplugins/mcp-automem/commit/5472c0982606937b8a715dd91caa5052fef12c3f))
* **install:** run [@latest](https://github.com/latest) so npx works inside a clone ([#295](https://github.com/verygoodplugins/mcp-automem/issues/295)) ([5a52c64](https://github.com/verygoodplugins/mcp-automem/commit/5a52c64f911b1ed56462e7c9cb3db71a98a31997))
* **mcp:** align tag and metadata tool descriptions with API behavior ([#277](https://github.com/verygoodplugins/mcp-automem/issues/277)) ([6f0add0](https://github.com/verygoodplugins/mcp-automem/commit/6f0add055a68653b7e326e568ac09f40709a4aec))
* **openclaw:** preserve omitted and explicit update tags ([#275](https://github.com/verygoodplugins/mcp-automem/issues/275)) ([34486b7](https://github.com/verygoodplugins/mcp-automem/commit/34486b78b5b843e90a9c036f258ab110fef50c4f))
* **policy:** align host tags and memory importance guidance ([#276](https://github.com/verygoodplugins/mcp-automem/issues/276)) ([a28550a](https://github.com/verygoodplugins/mcp-automem/commit/a28550afccfc6c0c2deab82adc07b79eb164bc9f))
* **server:** detect the remote MCP sidecar given as AUTOMEM_API_URL ([#291](https://github.com/verygoodplugins/mcp-automem/issues/291)) ([69c9e8a](https://github.com/verygoodplugins/mcp-automem/commit/69c9e8a0135e579d73db8c7e89731ce7db600eeb))
* **test:** require real service integration execution ([#278](https://github.com/verygoodplugins/mcp-automem/issues/278)) ([bc26559](https://github.com/verygoodplugins/mcp-automem/commit/bc26559b92c80ec321e3f36c718bc01fd99dc79a))


### Performance Improvements

* **server:** trim tool parameter descriptions ([#294](https://github.com/verygoodplugins/mcp-automem/issues/294)) ([4ee9bad](https://github.com/verygoodplugins/mcp-automem/commit/4ee9bad045bdc0bf0dd36b8bcc8e63a831ccd63d)), closes [#290](https://github.com/verygoodplugins/mcp-automem/issues/290)

## [0.17.0](https://github.com/verygoodplugins/mcp-automem/compare/mcp-automem-v0.16.0...mcp-automem-v0.17.0) (2026-10-20)


### Features

* add complete Cursor setup and session-start recall ([#262](https://github.com/verygoodplugins/mcp-automem/issues/262)) ([5a1d807](https://github.com/verygoodplugins/mcp-automem/commit/5a1d807e9da082bfd68caae4cf316c6951d33f5f))


### Bug Fixes

* **associate:** explain batch rejection from a pre-0.16.0 service ([#188](https://github.com/verygoodplugins/mcp-automem/issues/188)) ([f4c90ac](https://github.com/verygoodplugins/mcp-automem/commit/f4c90ac2b977322e05a9c7c023853ee872124e3c))
* **ci:** collapse duplicate semantic-pr-title check runs ([#256](https://github.com/verygoodplugins/mcp-automem/issues/256)) ([0638985](https://github.com/verygoodplugins/mcp-automem/commit/06389856ffc6cd2706463c7c80f21dafe7c9db51))
* **client:** refuse memory ids the API would reject before they reach a URL path ([#235](https://github.com/verygoodplugins/mcp-automem/issues/235)) ([ebb9b49](https://github.com/verygoodplugins/mcp-automem/commit/ebb9b49e8a656477d8e0bd3f7d165b52bc993233))
* **cli:** route setup to the guided installer ([#243](https://github.com/verygoodplugins/mcp-automem/issues/243)) ([b1bb608](https://github.com/verygoodplugins/mcp-automem/commit/b1bb60831e6910da179bb54734c33f26387f8065))
* **deps:** split vitest majors out of dev-toolchain-majors ([#253](https://github.com/verygoodplugins/mcp-automem/issues/253)) ([390582c](https://github.com/verygoodplugins/mcp-automem/commit/390582cf30511d12d34453c5df74d495b50c2339))
* **recall:** bound the whole recall response and keep trimmed pages pageable ([#238](https://github.com/verygoodplugins/mcp-automem/issues/238)) ([06f6fb1](https://github.com/verygoodplugins/mcp-automem/commit/06f6fb1c377557ef3288014486e0bb03c0688541))
* **recall:** keep t_valid, t_invalid and archived in json and ID-fetch output ([#236](https://github.com/verygoodplugins/mcp-automem/issues/236)) ([b688c88](https://github.com/verygoodplugins/mcp-automem/commit/b688c88dfedabcd0d3b4c95cd15991bf4b647933))
* **recall:** mark outside-scope results and keep relation endpoints in compact output ([#237](https://github.com/verygoodplugins/mcp-automem/issues/237)) ([5495d28](https://github.com/verygoodplugins/mcp-automem/commit/5495d280492954fd7c742bb14b0cb1182076e196))
* **recall:** reject params a recall mode cannot honor and correct the schema ([#234](https://github.com/verygoodplugins/mcp-automem/issues/234)) ([fdd3bf0](https://github.com/verygoodplugins/mcp-automem/commit/fdd3bf0597dd1eb6462815a7df8df19426f7b849))
* **recall:** return recall errors as isError tool results ([#233](https://github.com/verygoodplugins/mcp-automem/issues/233)) ([871e13b](https://github.com/verygoodplugins/mcp-automem/commit/871e13b480b937e1c90e658c5214735999f25011)), closes [#224](https://github.com/verygoodplugins/mcp-automem/issues/224)

## [0.16.0](https://github.com/verygoodplugins/mcp-automem/compare/mcp-automem-v0.15.0...mcp-automem-v0.16.0) (2026-08-23)


### Features

* add Grok Build AutoMem installer client ([#192](https://github.com/verygoodplugins/mcp-automem/issues/192)) ([2d1716f](https://github.com/verygoodplugins/mcp-automem/commit/2d1716ff5267e46eb5283980ae1f22f21cfe730d))
* **copilot:** add CLI and VS Code support ([#127](https://github.com/verygoodplugins/mcp-automem/issues/127)) ([cbeb3cb](https://github.com/verygoodplugins/mcp-automem/commit/cbeb3cba35bd169de62a7f551bc838e4e8b66d1b))
* **install:** add clickable terminal links and live wait counters ([#203](https://github.com/verygoodplugins/mcp-automem/issues/203)) ([3b53c74](https://github.com/verygoodplugins/mcp-automem/commit/3b53c74670ee88277373d47341eff28c0effebb6))
* **install:** onboarding polish for non-technical users ([#201](https://github.com/verygoodplugins/mcp-automem/issues/201)) ([cb899ed](https://github.com/verygoodplugins/mcp-automem/commit/cb899ededc0f81dab82199c77e8b353de918b636))


### Bug Fixes

* **client:** retry truncated GET JSON bodies from AutoMem ([#205](https://github.com/verygoodplugins/mcp-automem/issues/205)) ([fb3c629](https://github.com/verygoodplugins/mcp-automem/commit/fb3c6291c0fed877b2c42e67e7ec4f8e336cfcff))
* **copilot:** prefix CLI memory rule tool calls ([#186](https://github.com/verygoodplugins/mcp-automem/issues/186)) ([2816beb](https://github.com/verygoodplugins/mcp-automem/commit/2816beb7bb81d87bb8d592e8712fd8b4a7cc4f95))
* **copilot:** print usage for --help instead of installing ([#194](https://github.com/verygoodplugins/mcp-automem/issues/194)) ([92c2e33](https://github.com/verygoodplugins/mcp-automem/commit/92c2e33cb932b71d0df35fdc250778c6a51257af))
* **install:** explain local health timeouts with recovery steps ([#204](https://github.com/verygoodplugins/mcp-automem/issues/204)) ([4236027](https://github.com/verygoodplugins/mcp-automem/commit/42360272aef52977e38bad8ed61c34cecc79ac32))
* **install:** make the dry-run review say nothing will be written ([#200](https://github.com/verygoodplugins/mcp-automem/issues/200)) ([64161c5](https://github.com/verygoodplugins/mcp-automem/commit/64161c53b076b5cf44b1f721f757f33e860f63bb))
* pair inherited API keys with their endpoint across all installer hosts ([#197](https://github.com/verygoodplugins/mcp-automem/issues/197)) ([5ba3cce](https://github.com/verygoodplugins/mcp-automem/commit/5ba3cce779571f2549775fc5d7cbc3f2b88d4bb7))
* **recall:** keep content previews in budgeted formats ([#202](https://github.com/verygoodplugins/mcp-automem/issues/202)) ([768d06f](https://github.com/verygoodplugins/mcp-automem/commit/768d06fc2ec72fb2fafdd4cd185e4683721e1e0c))
* refuse stray rules-file markers across all installer hosts ([#198](https://github.com/verygoodplugins/mcp-automem/issues/198)) ([57f3a35](https://github.com/verygoodplugins/mcp-automem/commit/57f3a352fb26aff0af8a3ecafcd76dfda16d7f97))

## [Unreleased]

### Features

* **installer:** clickable terminal hyperlinks on actionable URLs, plus live attempt counters on the local and cloud wait spinners.

### Bug Fixes

* **installer:** choosing Local Docker no longer treats an inherited `AUTOMEM_API_URL` (for example from a project `.env`) as `--endpoint`.
* **installer:** when the local stack starts but `/health` never answers, print a recovery block (likely causes, docker commands, retry line) instead of the raw wait error. Cap the wait at 60s even if `/health` hangs, and quote `--local-dir` in those recovery commands.
* **recall:** show content previews in budgeted formats instead of replacing them with AutoMem summaries; keep relation stubs, metadata_keys, and the 18k-token budget. Empty content falls back to summary in the text channel.
* **client:** retry truncated GET 2xx/5xx JSON bodies (HTTP/2 framing cuts) instead of surfacing `Invalid JSON response (200)` on the first incomplete read. Parse failures on POST/PATCH/DELETE are not replayed.

## [0.15.0](https://github.com/verygoodplugins/mcp-automem/compare/mcp-automem-v0.14.0...mcp-automem-v0.15.0) (2026-06-26)


### ⚠ BREAKING CHANGES

* the installer no longer grants broad Bash/file-tool permissions or deny/ask defaults; it merges only the six mcp__memory__* entries. Existing installs keep their generic grants; only the four hook-era grants are removed on re-run.
* **hooks:** build/test/deploy results are no longer auto-captured into AutoMem; durable facts are stored by the model per the shared memory policy.

### Features

* **api:** parity with AutoMem v0.15.2 via mode-multiplexed params ([#112](https://github.com/verygoodplugins/mcp-automem/issues/112)) ([b81c63a](https://github.com/verygoodplugins/mcp-automem/commit/b81c63ae8f833feb4f6fb21e795c389f99a5dbe8))
* **hermes:** add Hermes Agent integration ([#141](https://github.com/verygoodplugins/mcp-automem/issues/141)) ([fdde107](https://github.com/verygoodplugins/mcp-automem/commit/fdde107c1c027c3c29bb3092679a31377faa8749))
* **hooks:** replace mechanical capture with LLM-judged storage nudge ([#147](https://github.com/verygoodplugins/mcp-automem/issues/147)) ([f597616](https://github.com/verygoodplugins/mcp-automem/commit/f597616ef1f6a2a54ea6bba872edc0f84d8af992))
* **installer:** add guided cloud setup ([#159](https://github.com/verygoodplugins/mcp-automem/issues/159)) ([3d268c2](https://github.com/verygoodplugins/mcp-automem/commit/3d268c28c92774881e29a5c4c708a6e168e7df8b))
* **installer:** auto-migrate legacy Claude Code hook entries ([#145](https://github.com/verygoodplugins/mcp-automem/issues/145)) ([cfa67c6](https://github.com/verygoodplugins/mcp-automem/commit/cfa67c68641af7091a237926faf9aa9bb00ccafc))
* plugin-first Claude Code install with guided installer and opt-in Stop nudge ([#154](https://github.com/verygoodplugins/mcp-automem/issues/154)) ([596be4d](https://github.com/verygoodplugins/mcp-automem/commit/596be4d7203b0cb43aa9de60cae265a9155e9260))
* rename AUTOMEM_ENDPOINT to AUTOMEM_API_URL ([#110](https://github.com/verygoodplugins/mcp-automem/issues/110)) ([29f9e8d](https://github.com/verygoodplugins/mcp-automem/commit/29f9e8df87e12ab48d32f22e4006cf6d7ca548fc))
* **store:** add supersede memory mode ([#132](https://github.com/verygoodplugins/mcp-automem/issues/132)) ([322f53d](https://github.com/verygoodplugins/mcp-automem/commit/322f53de0ed5887735fe1c6da4385911d53a697e))


### Bug Fixes

* **build:** avoid shell chmod in postbuild ([#158](https://github.com/verygoodplugins/mcp-automem/issues/158)) ([f67ac29](https://github.com/verygoodplugins/mcp-automem/commit/f67ac29c8f59fc75cd0f7c8296fabc5bc71638f9))
* close remaining AUTOMEM_ENDPOINT migration gaps ([#144](https://github.com/verygoodplugins/mcp-automem/issues/144)) ([cfcd9d0](https://github.com/verygoodplugins/mcp-automem/commit/cfcd9d009083c92b20d0667af9f4acd9a8149b6f))
* **hooks:** disable session-summary Stop hook by default ([#130](https://github.com/verygoodplugins/mcp-automem/issues/130)) ([8efb763](https://github.com/verygoodplugins/mcp-automem/commit/8efb763c0b61e69f65872700202b1154c8261939))
* **recall:** summary-first budgeted formats + token-aware response budget ([#146](https://github.com/verygoodplugins/mcp-automem/issues/146)) ([8009f2a](https://github.com/verygoodplugins/mcp-automem/commit/8009f2a898497cf4fb9371b5b6f2812d138c5483))
* self-terminate orphaned stdio MCP servers to stop a memory leak ([#137](https://github.com/verygoodplugins/mcp-automem/issues/137)) ([c03d706](https://github.com/verygoodplugins/mcp-automem/commit/c03d70677f29c5acfa6d4d2c86c9d5d30453b587))
* wrap hook commands in bash -c for Windows Git Bash ([#108](https://github.com/verygoodplugins/mcp-automem/issues/108)) ([#113](https://github.com/verygoodplugins/mcp-automem/issues/113)) ([34fcfe2](https://github.com/verygoodplugins/mcp-automem/commit/34fcfe2b7bdac6a99829c64cc74611e29af69a38))

## [0.14.0](https://github.com/verygoodplugins/mcp-automem/compare/mcp-automem-v0.13.0...mcp-automem-v0.14.0) (2026-04-23)


### Features

* **openclaw:** plugin-first memory parity with shared policy ([#107](https://github.com/verygoodplugins/mcp-automem/issues/107)) ([613e415](https://github.com/verygoodplugins/mcp-automem/commit/613e415e7ca891e8209f066d2d41de0c70069102))


### Bug Fixes

* accept HTTP 429 in link checker to prevent false CI failures ([#93](https://github.com/verygoodplugins/mcp-automem/issues/93)) ([4fc5124](https://github.com/verygoodplugins/mcp-automem/commit/4fc512469fe070f06ac7173d2877d6b398b4610c))
* **deps:** revert eslint to v9 and typescript to 5.x for compatibility ([#91](https://github.com/verygoodplugins/mcp-automem/issues/91)) ([86943c6](https://github.com/verygoodplugins/mcp-automem/commit/86943c6680ccda0508dd7b2ef3e3abc0f051283d))
* downgrade @eslint/js to ^9.0.0 to match eslint peer dependency ([#92](https://github.com/verygoodplugins/mcp-automem/issues/92)) ([682fded](https://github.com/verygoodplugins/mcp-automem/commit/682fdeddc835b80711eb84656c67d46123a10ffb))
* improve Claude Code Windows Python compatibility ([#102](https://github.com/verygoodplugins/mcp-automem/issues/102)) ([f0a4a0b](https://github.com/verygoodplugins/mcp-automem/commit/f0a4a0bc2659845599488850bca95fbda7b89f78))
* recover dependabot workflow compatibility ([#104](https://github.com/verygoodplugins/mcp-automem/issues/104)) ([22208a2](https://github.com/verygoodplugins/mcp-automem/commit/22208a20fa648f552bd61237bf66d037f974758f))

## [0.13.0](https://github.com/verygoodplugins/mcp-automem/compare/mcp-automem-v0.12.0...mcp-automem-v0.13.0) (2026-03-25)


### Features

* **cursor:** split global and project rules ([#81](https://github.com/verygoodplugins/mcp-automem/issues/81)) ([c34a8db](https://github.com/verygoodplugins/mcp-automem/commit/c34a8db61b6213bb31863e945edd71cb32138afd))
* overhaul OpenClaw plugin, MCP, and skill setup ([#77](https://github.com/verygoodplugins/mcp-automem/issues/77)) ([00d9ae2](https://github.com/verygoodplugins/mcp-automem/commit/00d9ae2756cbddd6d9c5062c706ed25e3cab9f90))
* sync tool schemas for SSE/MCP parity ([#71](https://github.com/verygoodplugins/mcp-automem/issues/71)) ([4a6c25c](https://github.com/verygoodplugins/mcp-automem/commit/4a6c25c51477a52679c580d8d5d399b6bd00bb91))


### Bug Fixes

* align associate_memories public relationship taxonomy ([#76](https://github.com/verygoodplugins/mcp-automem/issues/76)) ([daead2e](https://github.com/verygoodplugins/mcp-automem/commit/daead2e6e3e21de172a362638f270c6faea0b0b1))
* **hooks:** add stdin parsing, truncation guards, and dedup checks ([#85](https://github.com/verygoodplugins/mcp-automem/issues/85)) ([8279844](https://github.com/verygoodplugins/mcp-automem/commit/82798444e61e9d049e421957a0490a75ff104cc0))
* **recall:** remove legacy tag merge fallback ([#82](https://github.com/verygoodplugins/mcp-automem/issues/82)) ([5ca6fae](https://github.com/verygoodplugins/mcp-automem/commit/5ca6fae2638e4c08cc1ee9eadd76b5afdbcdb6ee))

## [0.12.0](https://github.com/verygoodplugins/mcp-automem/compare/mcp-automem-v0.11.1...mcp-automem-v0.12.0) (2026-02-06)

### OpenClaw Integration (New)

AutoMem now integrates with [OpenClaw](https://openclaw.ai) as a native **skill**. Your OpenClaw agent gets persistent semantic memory across all messaging platforms (WhatsApp, Telegram, Slack, Discord, Signal, iMessage, Teams, etc.).

**Quick setup:**

```bash
npx @verygoodplugins/mcp-automem openclaw --workspace ~/clawd
```

The skill teaches the bot to call AutoMem's HTTP API directly via `curl` — no mcporter, no MCP protocol overhead, no PATH issues. Includes behavioral rules for when to recall/store memories, importance levels, tagging conventions, and graceful error handling.

**What's included:**

- Native OpenClaw skill (`~/.openclaw/skills/automem/SKILL.md`) with full API reference
- CLI installer that configures env vars in `openclaw.json` and cleans up old installs
- String-aware JSON comment stripping for config parsing (won't corrupt URLs)
- Setup guide and troubleshooting docs

See [OpenClaw Setup Guide](./templates/openclaw/OPENCLAW_SETUP.md) for details.

### Bug Fixes

* sync all version files and add to release-please ([#63](https://github.com/verygoodplugins/mcp-automem/issues/63)) ([a967ca9](https://github.com/verygoodplugins/mcp-automem/commit/a967ca981c59ae1e60acda51aec6fd1761f399dd))

## [0.11.1](https://github.com/verygoodplugins/mcp-automem/compare/mcp-automem-v0.11.0...mcp-automem-v0.11.1) (2026-02-04)


### Bug Fixes

* prevent dotenv stdout noise in stdio mode ([#56](https://github.com/verygoodplugins/mcp-automem/issues/56)) ([e8b80ac](https://github.com/verygoodplugins/mcp-automem/commit/e8b80ac0176440d1ffb9ef83b73e4674ef90326a))

## [0.11.0](https://github.com/verygoodplugins/mcp-automem/compare/mcp-automem-v0.10.1...mcp-automem-v0.11.0) (2026-02-03)


### Features

* Add Claude Code plugin structure for AutoMem ([638dbd5](https://github.com/verygoodplugins/mcp-automem/commit/638dbd5f4f933712e9a17f3e1627f5ad7c537454))
* Add Cursor hooks integration with automatic memory capture ([86abd65](https://github.com/verygoodplugins/mcp-automem/commit/86abd65234ec8e6d34ad3857a730122c39cb5510))
* Add expansion filtering params for noise reduction ([1376277](https://github.com/verygoodplugins/mcp-automem/commit/1376277ac91f0b43682a0e31d3c6d839620eab2d))
* Add expansion filtering params for noise reduction ([2c1058e](https://github.com/verygoodplugins/mcp-automem/commit/2c1058e5c50cd897000ef45e800e3a062dd098f4))
* add integration tests and CLI smoke tests ([#51](https://github.com/verygoodplugins/mcp-automem/issues/51)) ([f89a92d](https://github.com/verygoodplugins/mcp-automem/commit/f89a92dca138510bd02349d88f281205e465db47))
* add MCP Registry support ([#16](https://github.com/verygoodplugins/mcp-automem/issues/16)) ([ee9571e](https://github.com/verygoodplugins/mcp-automem/commit/ee9571eb874eb188a48f58859cb43be368435c0c))
* add memory content size guidelines and warnings ([5ac5833](https://github.com/verygoodplugins/mcp-automem/commit/5ac5833cfd357dd173fbb7638d6e5b44a87e3fc8))
* **claude-code:** add SessionStart hook for automatic memory recall ([2a4859b](https://github.com/verygoodplugins/mcp-automem/commit/2a4859b1d552dd147246701da5a9513aa66f86e8))
* **claude-code:** add SessionStart hook for automatic memory recall ([8e4fdc7](https://github.com/verygoodplugins/mcp-automem/commit/8e4fdc7ccb69ad6b9663277d402a39c71e3c6eb3))
* **cursor-hooks:** Add automatic log rotation to prevent disk bloat ([da0b265](https://github.com/verygoodplugins/mcp-automem/commit/da0b26515bc0304db10c7d6c146fde3af5ffee44))
* **cursor-hooks:** Add verbose logging to show memory content ([9b90443](https://github.com/verygoodplugins/mcp-automem/commit/9b904431ca4975ccf373e2a9399633106fe1d9fd))
* Initial release of MCP AutoMem server ([4b5f262](https://github.com/verygoodplugins/mcp-automem/commit/4b5f262275fc6076d1f1252111f1636d0e80f1f8))
* Memory content size guidelines and warnings ([909f07a](https://github.com/verygoodplugins/mcp-automem/commit/909f07ab91ad2c48945d363192e121c7a3f1c3db))
* **recall:** add expansion filtering parameters (expand_min_importance, expand_min_strength) ([fb4bfd5](https://github.com/verygoodplugins/mcp-automem/commit/fb4bfd5e4319693d5491a39f6d4680167d729b82))
* unify recall_memory and recall_memory_multi into single tool ([ef866da](https://github.com/verygoodplugins/mcp-automem/commit/ef866dad1bf9324804616cfe52eeba2f6c7d38a2))
* upgrade SDK to 1.25.1 and add MCP registry support ([766c857](https://github.com/verygoodplugins/mcp-automem/commit/766c857aacf8be9dc4056e99a84ace952713d354))
* upgrade SDK to 1.25.1 and add MCP registry support ([14a06ce](https://github.com/verygoodplugins/mcp-automem/commit/14a06ce7f0b7797289f149d04eed0b871d4caa0e))
* v0.8.0 - Advanced recall capabilities and MCP best practices ([c8f1dcc](https://github.com/verygoodplugins/mcp-automem/commit/c8f1dcce261fd1beacee7ee90becb1ad648a96df))
* v0.8.0 - Advanced recall capabilities and MCP best practices ([48e1fa2](https://github.com/verygoodplugins/mcp-automem/commit/48e1fa263ec93c309a2e8bc1fe063a1a243d9688))


### Bug Fixes

* add exponential backoff retry logic for transient API failures ([6395689](https://github.com/verygoodplugins/mcp-automem/commit/63956893dd3b911038c6d8eaaabf5ec57b941c7a))
* add missing success field to associate_memories response ([#12](https://github.com/verygoodplugins/mcp-automem/issues/12)) ([baa697b](https://github.com/verygoodplugins/mcp-automem/commit/baa697b6fd07a4e2e9b193ee0e7f5e88b476e0d0))
* add security.yml workflow with CodeQL v4 ([861d60f](https://github.com/verygoodplugins/mcp-automem/commit/861d60f3d6a00484e9dfcc8f96c876ae61b7c581))
* Add structuredContent to all tool handlers ([c0615ef](https://github.com/verygoodplugins/mcp-automem/commit/c0615ef624c8cc702603ced72ae7d0cab788cd6a))
* address coderabbit review feedback ([7e15521](https://github.com/verygoodplugins/mcp-automem/commit/7e15521097fc56b604b887b1b345ac7dbeaacb9e))
* allowlist MCP SDK ReDoS vulnerability (GHSA-8r9q-7v3j-jr4g) ([129b665](https://github.com/verygoodplugins/mcp-automem/commit/129b665cd2fa59628d229e3855aee13852c2c68a))
* **auth:** accept AUTOMEM_API_TOKEN alias ([#27](https://github.com/verygoodplugins/mcp-automem/issues/27)) ([3dfcd1f](https://github.com/verygoodplugins/mcp-automem/commit/3dfcd1f18346677d487575004ad5ec50007a40cf)), closes [#26](https://github.com/verygoodplugins/mcp-automem/issues/26)
* **claude-code:** avoid osascript quoting errors ([#30](https://github.com/verygoodplugins/mcp-automem/issues/30)) ([474c47b](https://github.com/verygoodplugins/mcp-automem/commit/474c47b97cfe2ec76b5857ce775d350edc10a0af))
* correct .mcpb filename and update community links ([#49](https://github.com/verygoodplugins/mcp-automem/issues/49)) ([a3b8c71](https://github.com/verygoodplugins/mcp-automem/commit/a3b8c71f54a3d58d5d54e2c7ac0cb9dddfbb4ff0))
* **cursor-hooks:** Read AUTOMEM env vars from mcp.json ([7c73ce3](https://github.com/verygoodplugins/mcp-automem/commit/7c73ce38cb2a5e32469703d34bf9569fde2084e9))
* enforce security audits and fix server.json structure ([f7dc0a1](https://github.com/verygoodplugins/mcp-automem/commit/f7dc0a1aa63f0c1f021f661297022c36718b7e73))
* exclude GitHub compare URLs from link checker ([#52](https://github.com/verygoodplugins/mcp-automem/issues/52)) ([d7212fd](https://github.com/verygoodplugins/mcp-automem/commit/d7212fd6507d2b1c56424c8da46dd8a055463ce7))
* function name in CLAUDE_MD_MEMORY_RULES.md ([3d102d5](https://github.com/verygoodplugins/mcp-automem/commit/3d102d53adcd81dda8deca2f8beb46115f1a3fd3))
* harden hook scripts and queue cleanup ([0d992d7](https://github.com/verygoodplugins/mcp-automem/commit/0d992d721184ca3a058b91c740094bf1c218add9))
* Match structuredContent to outputSchema for recall_memory ([97e8d0f](https://github.com/verygoodplugins/mcp-automem/commit/97e8d0f30914221231ac5ba7bc203a1e82937144))
* **plugin:** make process-session-memory.py self-contained ([#39](https://github.com/verygoodplugins/mcp-automem/issues/39)) ([a96173c](https://github.com/verygoodplugins/mcp-automem/commit/a96173c9d56cb2ed0fb2a4d8396445390668a991)), closes [#36](https://github.com/verygoodplugins/mcp-automem/issues/36)
* **queue:** handle ENOENT errors when deleting queue file ([#29](https://github.com/verygoodplugins/mcp-automem/issues/29)) ([a98f2e5](https://github.com/verygoodplugins/mcp-automem/commit/a98f2e55920181b2757edb7ed13f215846d68915))
* reduce Cursor stderr noise and stdio flapping ([6354d64](https://github.com/verygoodplugins/mcp-automem/commit/6354d64cf6fde6f12996da9e2894e8de3e934851))
* reduce Cursor stderr noise and stdio flapping ([c07171a](https://github.com/verygoodplugins/mcp-automem/commit/c07171a75d390524d197da1c18c3bb5d8850be9e))
* Refactor AutoMem plugin structure and update docs ([0c2453a](https://github.com/verygoodplugins/mcp-automem/commit/0c2453a73fcaeff2081dafd036dca4b67a43191c))
* reject oversized memories and use placeholder for month tags ([bc6f730](https://github.com/verygoodplugins/mcp-automem/commit/bc6f7301cf3f003ab47ac0de51b158fb3c187473))
* remove duplicate hooks declaration causing load error ([#35](https://github.com/verygoodplugins/mcp-automem/issues/35)) ([65d6db5](https://github.com/verygoodplugins/mcp-automem/commit/65d6db54c7b450b33af02f6659c420cade1cd0c2))
* resolve MD033 linter warnings for HTML elements ([bc2a4a5](https://github.com/verygoodplugins/mcp-automem/commit/bc2a4a5996ba8fb63941d53517b3ab45d16f953d))
* Update Cursor install button to official deeplink format ([70ef846](https://github.com/verygoodplugins/mcp-automem/commit/70ef846c6cddea53d5be925d98826f683e690954))
* use correct better-npm-audit version (3.11.0) ([31db0ab](https://github.com/verygoodplugins/mcp-automem/commit/31db0aba8fc7a77c7296779310f5f908cb22d372))
* use release-please manifest mode for server.json updates ([#46](https://github.com/verygoodplugins/mcp-automem/issues/46)) ([15a5831](https://github.com/verygoodplugins/mcp-automem/commit/15a5831d7f06f0da5d487a22286353fdc5451f45))

## [0.10.1](https://github.com/verygoodplugins/mcp-automem/compare/v0.10.0...v0.10.1) (2026-02-02)


### Bug Fixes

* **auth:** accept AUTOMEM_API_TOKEN alias ([#27](https://github.com/verygoodplugins/mcp-automem/issues/27)) ([3dfcd1f](https://github.com/verygoodplugins/mcp-automem/commit/3dfcd1f18346677d487575004ad5ec50007a40cf)), closes [#26](https://github.com/verygoodplugins/mcp-automem/issues/26)
* **claude-code:** avoid osascript quoting errors ([#30](https://github.com/verygoodplugins/mcp-automem/issues/30)) ([474c47b](https://github.com/verygoodplugins/mcp-automem/commit/474c47b97cfe2ec76b5857ce775d350edc10a0af))
* **queue:** handle ENOENT errors when deleting queue file ([#29](https://github.com/verygoodplugins/mcp-automem/issues/29)) ([a98f2e5](https://github.com/verygoodplugins/mcp-automem/commit/a98f2e55920181b2757edb7ed13f215846d68915))
* remove duplicate hooks declaration causing load error ([#35](https://github.com/verygoodplugins/mcp-automem/issues/35)) ([65d6db5](https://github.com/verygoodplugins/mcp-automem/commit/65d6db54c7b450b33af02f6659c420cade1cd0c2))

## [0.10.0](https://github.com/verygoodplugins/mcp-automem/compare/v0.9.1...v0.10.0) (2026-01-06)


### Features

* add MCP Registry support ([#16](https://github.com/verygoodplugins/mcp-automem/issues/16)) ([ee9571e](https://github.com/verygoodplugins/mcp-automem/commit/ee9571eb874eb188a48f58859cb43be368435c0c))
* add memory content size guidelines and warnings ([5ac5833](https://github.com/verygoodplugins/mcp-automem/commit/5ac5833cfd357dd173fbb7638d6e5b44a87e3fc8))
* **claude-code:** add SessionStart hook for automatic memory recall ([2a4859b](https://github.com/verygoodplugins/mcp-automem/commit/2a4859b1d552dd147246701da5a9513aa66f86e8))
* **claude-code:** add SessionStart hook for automatic memory recall ([8e4fdc7](https://github.com/verygoodplugins/mcp-automem/commit/8e4fdc7ccb69ad6b9663277d402a39c71e3c6eb3))
* Memory content size guidelines and warnings ([909f07a](https://github.com/verygoodplugins/mcp-automem/commit/909f07ab91ad2c48945d363192e121c7a3f1c3db))
* upgrade SDK to 1.25.1 and add MCP registry support ([766c857](https://github.com/verygoodplugins/mcp-automem/commit/766c857aacf8be9dc4056e99a84ace952713d354))
* upgrade SDK to 1.25.1 and add MCP registry support ([14a06ce](https://github.com/verygoodplugins/mcp-automem/commit/14a06ce7f0b7797289f149d04eed0b871d4caa0e))


### Bug Fixes

* add exponential backoff retry logic for transient API failures ([6395689](https://github.com/verygoodplugins/mcp-automem/commit/63956893dd3b911038c6d8eaaabf5ec57b941c7a))
* add security.yml workflow with CodeQL v4 ([861d60f](https://github.com/verygoodplugins/mcp-automem/commit/861d60f3d6a00484e9dfcc8f96c876ae61b7c581))
* address coderabbit review feedback ([7e15521](https://github.com/verygoodplugins/mcp-automem/commit/7e15521097fc56b604b887b1b345ac7dbeaacb9e))
* allowlist MCP SDK ReDoS vulnerability (GHSA-8r9q-7v3j-jr4g) ([129b665](https://github.com/verygoodplugins/mcp-automem/commit/129b665cd2fa59628d229e3855aee13852c2c68a))
* enforce security audits and fix server.json structure ([f7dc0a1](https://github.com/verygoodplugins/mcp-automem/commit/f7dc0a1aa63f0c1f021f661297022c36718b7e73))
* function name in CLAUDE_MD_MEMORY_RULES.md ([3d102d5](https://github.com/verygoodplugins/mcp-automem/commit/3d102d53adcd81dda8deca2f8beb46115f1a3fd3))
* harden hook scripts and queue cleanup ([0d992d7](https://github.com/verygoodplugins/mcp-automem/commit/0d992d721184ca3a058b91c740094bf1c218add9))
* reduce Cursor stderr noise and stdio flapping ([6354d64](https://github.com/verygoodplugins/mcp-automem/commit/6354d64cf6fde6f12996da9e2894e8de3e934851))
* reduce Cursor stderr noise and stdio flapping ([c07171a](https://github.com/verygoodplugins/mcp-automem/commit/c07171a75d390524d197da1c18c3bb5d8850be9e))
* Refactor AutoMem plugin structure and update docs ([0c2453a](https://github.com/verygoodplugins/mcp-automem/commit/0c2453a73fcaeff2081dafd036dca4b67a43191c))
* reject oversized memories and use placeholder for month tags ([bc6f730](https://github.com/verygoodplugins/mcp-automem/commit/bc6f7301cf3f003ab47ac0de51b158fb3c187473))
* resolve MD033 linter warnings for HTML elements ([bc2a4a5](https://github.com/verygoodplugins/mcp-automem/commit/bc2a4a5996ba8fb63941d53517b3ab45d16f953d))
* use correct better-npm-audit version (3.11.0) ([31db0ab](https://github.com/verygoodplugins/mcp-automem/commit/31db0aba8fc7a77c7296779310f5f908cb22d372))

## 0.9.1 - 2025-12-10

### Fixed
- **associate_memories structured output**: Fixed missing `success` field in response that caused "Structured content does not match output schema" error

## 0.9.0 - 2025-12-10

### Added
- **Expansion filtering parameters**: Reduce noise in graph-expanded results
- **Version-aware template updates**: The `cursor` command now detects outdated `automem.mdc` files
  - Shows what's new in the latest version
  - Prompts user before updating (use `--yes` to auto-update)
  - Creates backup before overwriting
  - Templates now include version markers for future upgrade detection
  - Version is read dynamically from `package.json` (single source of truth)
  - `expand_min_importance` - Minimum importance score for expanded results (0-1)
  - `expand_min_strength` - Minimum relation strength to follow during expansion (0-1)
  - Server-side filtering keeps seed results intact, only filters expanded memories
  - Addresses issue where `expand_relations=true` returned too many low-relevance memories

### Changed
- Updated `RecallMemoryArgs` interface with expansion filtering parameters
- Updated `AutoMemClient.recallMemory()` to pass filtering params to backend

### Documentation
- Updated `INSTALLATION.md` with new expansion filtering parameters
- Updated `templates/cursor/automem.mdc.template` with filtering examples
- Updated `templates/CLAUDE_MD_MEMORY_RULES.md` with filtering parameters
- Updated `README.md` feature list

### Note
- Requires AutoMem server v0.9.2+ for full filtering support

## 0.8.1 - 2025-12-04

### Fixed
- **MCP spec compliance**: All tool handlers now return `structuredContent` alongside `content`
  - Required when `outputSchema` is defined per MCP specification
  - Fixes error: "Tool has an output schema but did not return structured content"
- **recall_memory output**: Changed `memories` to `results` to match `outputSchema`
- Added `dedup_removed` field to recall output

## 0.8.0 - 2025-12-02

### Changed
- **Claude Code integration simplified**: Removed hook-based capture system in favor of direct MCP usage
  - Removed all automatic capture hooks (builds, commits, edits, tests, deployments, errors)
  - Removed queue-based processing (Python processors, cleanup scripts)
  - Removed desktop notifications (smart-notify.sh)
  - Now uses simple approach: MCP permissions + memory rules in CLAUDE.md
  - Philosophy: Trust Claude + good instructions > automated hooks that guess significance
  - Claude has direct MCP access and can judge what's worth storing
- **Claude Code now stable**: Removed "experimental" warning from README and documentation
  - Platform support table updated: Claude Code now shows "✅ Full" status
  - Simplified installation: just permissions + memory rules

### Removed
- `templates/claude-code/hooks/` - All hook scripts (capture-*.sh, session-memory.sh)
- `templates/claude-code/scripts/` - Python processors, queue cleanup, notifications
- `templates/claude-code/profiles/` - Profile system (lean/extras no longer needed)
- `--profile` CLI flag from `claude-code` command
- `templates/warp/` - Warp Terminal integration (niche use case, reduces maintenance)

### Added
- **Advanced recall capabilities**: Exposed AutoMem server's multi-hop reasoning and context features
  - `expand_entities` - Multi-hop reasoning via entity expansion (e.g., "What is Amanda's sister's job?" finds Rachel → Rachel's job)
  - `expand_relations` - Follow graph relationships (RELATES_TO, LEADS_TO, etc.) from seed results
  - `auto_decompose` - Automatically split complex queries into sub-queries for broader recall
  - `context` - Context label for preference boosting (e.g., "coding-style", "architecture")
  - `language` - Programming language hint to prioritize language-specific memories
  - `active_path` - Current file path for automatic language detection
  - `context_tags` - Priority tags to boost in results
  - `context_types` - Priority memory types (Decision, Pattern, etc.) to boost
  - `priority_ids` - Specific memory IDs to ensure inclusion in results
  - `expansion_limit`, `relation_limit` - Control expansion depth

- **MCP 2025 best practices**: Enhanced tool definitions for better LLM usage
  - Added `title` to all tools for human-readable display
  - Added `annotations` with hints: `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`
  - Added `outputSchema` to all tools for structured response expectations
  - Added detailed usage examples and "When to use" sections in tool descriptions
  - All 11 relationship types now properly documented in `associate_memories` schema

- **Enhanced response information**:
  - `expansion` metadata in recall results (seed_count, expanded_count, relation_limit)
  - `entity_expansion` metadata (entities_found, expanded_count)
  - `context_priority` metadata (applied language, context, priority tags/types)

### Changed
- Updated `RecallMemoryArgs` interface with all new parameters
- Updated `RecallResult` interface with expansion metadata
- Enhanced `AutoMemClient.recallMemory()` to pass all new parameters to backend
- Improved recall handler to display expansion information in response

### Documentation
- **INSTALLATION.md**: Comprehensive update to MCP Tools section
  - Full parameter documentation for all tools
  - Graph expansion examples with multi-hop reasoning
  - Context-aware recall examples for coding tasks
  - Association best practices with strength guidelines
- **templates/cursor/automem.mdc.template**: Added Advanced Recall Features section
  - Multi-hop reasoning examples
  - Graph expansion and auto-decomposition
  - Context-aware coding patterns
  - Priority injection for specific memories
- **templates/CLAUDE_MD_MEMORY_RULES.md**: Updated recall patterns
  - Multi-query recall, entity expansion, graph expansion
  - Context-aware recall for coding tasks
  - Auto query decomposition

### Technical
- Bumped version to 0.8.0 in `src/index.ts`
- Types now fully aligned with AutoMem server API capabilities

## 0.7.0 - 2025-12-02

### Changed
- **Unified `recall_memory` tool**: Consolidated `recall_memory` and `recall_memory_multi` into a single tool
  - Now accepts both `query` (string) for single searches and `queries` (array) for multi-query searches
  - Server-side deduplication automatically handles overlapping results
  - Simpler mental model: one tool for all recall operations
  - Displays deduplication info when multiple queries are used

### Added
- `queries` parameter to `recall_memory` tool schema
- `dedup_removed` and `deduped_from` fields in response types
- Support for `queries` array in `AutoMemClient.recallMemory()`

### Removed
- `recall_memory_multi` tool (functionality merged into `recall_memory`)

### Benefits
- Fewer tools = less confusion for LLMs
- Backward compatible: existing `query` usage unchanged
- Multi-query support just works when you pass `queries` array

## 0.6.2 - 2025-10-14

### Added
- **Memory association documentation**: Added detailed association patterns and examples to `INSTALLATION.md`
  - Comprehensive guide on linking related memories
  - When and how to create associations between memories
  - Examples of common association patterns
  - Best practices for building a knowledge graph

### Improved
- **Parallel recall performance**: Updated `recall_memory` handler to fetch primary and tag-based results in parallel
  - Better performance through concurrent API calls
  - More robust error handling and result merging
  - Enhanced reliability when combining multiple data sources
- **HTTP request timeout**: Set 25-second timeout for all AutoMem API requests in client
  - Prevents hung connections
  - Better error handling for slow/unavailable services

## 0.6.1 - 2025-10-05

### Changed
- **Updated templates for new AutoMem API type field**: All templates now use explicit `type` parameter instead of `[TYPE]` prefixes in content
  - Added support for memory classification types: `Decision`, `Pattern`, `Insight`, `Preference`, `Style`, `Habit`, `Context`
  - Added `confidence` parameter (defaults to 0.9 when type is provided, auto-computed otherwise)
  - Removed `[DECISION]`, `[BUG-FIX]`, `[PATTERN]`, etc. prefixes from content examples
  - Updated all code examples to use clean content with explicit type field
  - Type is optional - omit for auto-classification by enrichment pipeline
- **Template updates**:
  - `templates/cursor/automem.mdc.template` - Complete rewrite with new type field approach
  - `AGENTS.md` - Updated with type field examples and removed redundant `codex` tag
  - `templates/CLAUDE_MD_MEMORY_RULES.md` - Comprehensive type field documentation
  - `templates/codex/memory-rules.md` - Updated examples and removed redundant `codex` tag
  - `templates/warp/warp-rules.md` - Terminal-focused type field examples
- **Documentation improvements**:
  - Added "Memory Types" section to cursor template explaining all valid types
  - Added "Type selection guide" with best practices
  - Updated "Content Structure" section with cleaner examples
  - Added note to avoid type prefixes in "NEVER STORE" section
  - Updated Tool Reference with full parameter documentation

### Benefits
- Cleaner, more semantic memory content without bracket prefixes
- Better auto-classification when type is omitted
- More accurate categorization with explicit type field
- Consistent API usage across all platforms
- Forward-compatible with future AutoMem API enhancements

## 0.6.0 - 2025-10-04

### Breaking Changes
- **Removed Cursor hooks-based installation**: Simplified Cursor integration to use `.cursor/rules/automem.mdc` only
  - Deleted `templates/cursor/hooks/` directory and all hook scripts
  - Deleted `templates/CURSOR_HOOKS_INTEGRATION.md` (668 lines)
  - Deleted `templates/cursor/AGENTS.md.template`, `.cursorrules.template`, and multi-agent templates
  - Removed `--hooks` flag from `cursor` CLI command
  - Rationale: Cursor's hook system proved unreliable and overly complex. The `.mdc` rule file approach is simpler, more stable, and gives better results with less maintenance burden.

### Claude Code Improvements
- **Marked as experimental**: Claude Code hooks-based installation now clearly labeled as experimental throughout
  - Added prominent ⚠️ warnings to `INSTALLATION.md` and `templates/CLAUDE_CODE_INTEGRATION.md`
  - Added CLI warning during installation explaining experimental status and default profile
  - Updated README.md platform table: Changed from "✅ Full" to "⚠️ Experimental"
- **Simplified setup and documentation**:
  - Removed redundant `settings.lean.json` profile (main `settings.json` is now the lean default)
  - Simplified optional hooks documentation - now points to `profiles/settings.extras.json` instead of verbose JSON examples
  - Added `queue-cleanup.sh` script for deduplication at session end
  - Strengthened opt-in messaging in `CLAUDE_MD_MEMORY_RULES.md`
  - Default profile now explicitly documented as minimal (git commits + builds only)
- **Profile system cleanup**:
  - Main `settings.json` is the default lean profile (git commits + builds + queue cleanup)
  - `profiles/settings.extras.json` remains for users who want all optional hooks
  - Clear guidance on using `--profile extras` flag

### Documentation
- **Simplified Railway deployment guide**:
  - Removed screenshot image references throughout (images will be added to documentation site)
  - Streamlined manual setup instructions
  - Consolidated storage setup steps (removed redundant FalkorDB volume section from README)
  - Clearer step numbering and flow
- **Installation guide improvements**:
  - More prominent experimental warnings for Claude Code
  - Simplified Warp Terminal setup (now references template files directly)
  - Improved clarity around platform support status
  - Better distinction between stable (Claude Desktop, Cursor) and experimental (Claude Code) integrations
- **Template cleanup**:
  - Removed 11 obsolete Cursor template files (hooks, agents, rules)
  - Updated inline documentation in remaining templates
  - Simplified config examples

### Fixed
- **Uninstall command**: Updated to handle new simplified Cursor setup (no hooks to remove)
- **CLI cursor command**: Removed hook-related logic, focused on `.mdc` rule file only

### Removed
- All Cursor hooks infrastructure (563 lines of hook scripts)
- `CURSOR_HOOKS_INTEGRATION.md` documentation
- Multi-agent Cursor templates (AGENTS.md, memory-keeper.md, project-assistant.md)
- Obsolete screenshots (cursor-hooks-1.jpg, cursor-settings-1.jpg)
- Redundant Claude Code lean profile

### Development
- Built and compiled TypeScript changes to `dist/`
- Updated all affected CLI commands and handlers
- Total reduction: ~3,982 lines removed, ~1,218 lines modified/added (net -2,764 lines)

### Philosophy
This release focuses on **simplicity and reliability**. By removing the experimental Cursor hooks system and marking Claude Code as experimental, we're being more honest about what's production-ready (Claude Desktop + Cursor .mdc rules) versus what's still evolving (Claude Code automation). The default experience is now cleaner, with advanced features clearly opt-in.

## 0.5.0 - 2025-10-01

### Added
- **Cursor Hooks Integration**: Complete automation hooks system for Cursor IDE
  - `beforeSubmitPrompt` hook - Session initialization + automatic memory recall with context injection
  - `afterFileEdit` hook - Captures significant code changes to memory queue
  - `beforeShellExecution` hook - Audits shell commands (git commits, builds, tests, deploys)
  - `stop` hook - Drains memory queue to AutoMem service at session end
  - Automatic memory recall at conversation start with relevant context injected into AI
  - Smart filtering (skips lock files, node_modules, trivial changes)
  - Non-blocking queue processing in background
  - Comprehensive logging (`~/.cursor/logs/hooks.log`)
- **Hook Templates**:
  - `templates/cursor/hooks/init-session.sh` - Session init + recall (with 2s timeout)
  - `templates/cursor/hooks/capture-edit.sh` - Edit capture with significance scoring
  - `templates/cursor/hooks/audit-shell.sh` - Command auditing (always allows, queues if significant)
  - `templates/cursor/hooks/drain-queue.sh` - Background queue processor
  - `templates/cursor/hooks.json` - Hook configuration for `~/.cursor/hooks.json`
  - `templates/cursor/scripts/memory-filters.json` - Configurable filters and thresholds
- **CLI Enhancement**: Added `--hooks` flag to `cursor` command
  - `npx @verygoodplugins/mcp-automem cursor --hooks` - Installs hooks to `~/.cursor/`
  - Merges with existing `hooks.json` if present (with backup)
  - Copies hook scripts and makes them executable
  - Provides detailed installation feedback and debug information
- **Documentation**:
  - `templates/CURSOR_HOOKS_INTEGRATION.md` - Complete 500+ line guide covering:
    - Architecture and data flow diagrams
    - Hook-by-hook technical reference
    - Configuration and customization
    - Troubleshooting and debugging
    - Advanced usage (custom hooks, gating, multiple hooks per event)
    - Comparison with Claude Code hooks
  - Updated `INSTALLATION.md` with hooks section and verification steps
  - Updated CLI help text with `--hooks` option and examples

### Technical Details
- Cursor hooks use JSON stdin/stdout communication (vs Claude Code's env vars)
- `beforeSubmitPrompt` enables automatic memory recall (impossible in Claude Code)
- Hooks can block/gate operations (Claude Code hooks are fire-and-forget)
- Hook scripts are cross-platform compatible (bash with python3 for JSON parsing)
- Queue format: JSONL (one memory entry per line)
- Importance scoring: 0.5-0.9 based on edit count and chars changed
- Command detection: Pattern matching for git, build, test, deploy, docker

### Performance
- Non-blocking recall (2s timeout to avoid conversation delays)
- Background queue draining (doesn't block session end)
- Filtered processing (skips ~90% of trivial changes)
- Efficient JSON parsing (jq + python3)

### Improvements
- **Verbose logging**: All hooks now log full JSON content of captured memories
  - Users can see exactly what's being stored in `~/.cursor/logs/hooks.log`
  - Helps with debugging and building trust in the automation
  - Shows importance scoring, tags, metadata for each memory
- **Automatic log rotation**: Prevents infinite log file growth
  - Rotates when `hooks.log` exceeds 10MB
  - Keeps one backup (`hooks.log.old`)
  - Maximum disk usage: ~20MB
  - No user configuration required

### Fixed
- **Environment variable inheritance**: Hooks now read `AUTOMEM_ENDPOINT` and `AUTOMEM_API_KEY` from `~/.cursor/mcp.json`
  - Fixes issue where hooks defaulted to localhost instead of using Cursor's configured endpoint
  - Both `init-session.sh` and `drain-queue.sh` now export env vars before calling npx
  - Logs show which endpoint is being used for debugging

## 0.4.0 - 2025-10-01

### Added
- **One-click install for Cursor**: Added install button using Cursor's MCP deeplink protocol
  - Beautiful dark-themed install button with Cursor branding
  - Uses `cursor://anysphere.cursor-deeplink/mcp/install` with base64 encoded config
  - Eliminates manual JSON editing for initial setup
  - Includes detailed "How it works" section with link format breakdown
  - Users configure `AUTOMEM_ENDPOINT` after installation
  - Follows Cursor's official [MCP Install Links](https://cursor.com/docs/mcp/install-links) specification
- **Warp Terminal support**: Complete integration for AI-powered terminal assistance with persistent memory
  - Added Warp section to README.md with platform support table
  - Created comprehensive Warp setup guide in INSTALLATION.md
  - Created `templates/warp/` directory with:
    - `warp-rules.md` - Memory-first terminal assistance rules with project auto-detection
    - `mcp.json` - Warp MCP server configuration template
    - `README.md` - Warp-specific setup and usage guide
  - Features:
    - Project context auto-detection from `package.json`, `.git/config`, or directory name
    - Smart memory recall on directory changes and context queries
    - Command history with context awareness
    - Terminal-optimized communication style (terse, command-first)
    - Memory storage for setup commands, debugging patterns, and deployment procedures
    - Cross-platform memory sync (Warp ↔ Cursor ↔ Claude Code ↔ Claude Desktop)
- Added Warp troubleshooting section to INSTALLATION.md
- Screenshots demonstrating Warp + AutoMem in action

### Documentation
- **Consolidated documentation structure**: Single source of truth approach
  - All platform setup instructions in INSTALLATION.md
  - Removed redundant template READMEs (templates/warp/README.md, templates/codex/README.md)
  - Added helpful inline comments to template config files
  - Kept templates/CLAUDE_CODE_INTEGRATION.md as technical deep-dive for complex hook system
- Updated README.md platform support table to include Warp Terminal and OpenAI Codex
- **Warp Terminal support**: Complete integration guide in INSTALLATION.md
  - AI rules template with project auto-detection
  - Memory-first terminal assistance patterns
  - Template files with inline documentation
- **OpenAI Codex support**: Complete setup guide in INSTALLATION.md
  - TOML configuration format (`~/.codex/config.toml`)
  - Template with inline comments and examples
  - CLI, IDE extension, and cloud agent usage
  - GitHub integration workflow
  - Cross-platform memory sync

## 0.3.1 - 2025-10-01

### Security & Privacy
- **Removed public AutoMem endpoint** from all templates and default configuration
- Changed default endpoint to `localhost:8001` (users must deploy their own instance)
- Updated all template files to use placeholder URLs (`your-automem-instance.railway.app`)
- Ensures no shared/public endpoints are inadvertently used

### Documentation
- Split documentation into marketing-focused `README.md` and technical `INSTALLATION.md`
- Fixed all internal documentation links (removed non-existent `CURSOR_SETUP.md` references)
- Added `automem.ai` domain references throughout documentation
- Clarified separation between MCP client (this package) and AutoMem service (backend)

### Changed
- Updated config templates to require explicit endpoint configuration
- Improved template placeholder clarity for user customization

## 0.3.0 - 2025-10-01

### Added
- **Cursor IDE support**: New `cursor` command for project-level setup with `.cursor/rules/` agent files
  - `npx @verygoodplugins/mcp-automem cursor` - Sets up memory-first development workflow
  - Supports `--dry-run`, `--dir`, `--name`, `--desc` options
  - Creates `.cursorrules` and `.cursor/rules/` directory with memory-keeper and project-assistant agents
- **Migration tool**: `migrate` command to convert between manual/cursor configurations
- **Uninstall tool**: `uninstall cursor` command to cleanly remove Cursor setup
- **Global user rules guide**: README now includes optional prompt for Cursor Settings > General > Rules for AI

### Fixed
- **Cross-platform compatibility**: Claude Desktop config path now supports macOS, Windows, and Linux
- **CLI argument validation**: Added bounds checking and error messages for all CLI parsers
- **Logical operator precedence**: Fixed search condition in migrate.ts to require "memory" AND ("store" OR "recall")
- **Logging accuracy**: File existence check now tracks state before write operation

### Changed
- Removed experimental global installation code (database injection approach)
- Improved CLI error messages with actionable feedback
- Updated README with clearer installation guidance and global setup instructions

### Documentation
- Added `INSTALLATION.md` with comprehensive platform-specific setup guides
- Enhanced README with marketing-focused content and global user rules section
- Updated help text to reference README for global configuration

## 0.2.0 - 2025-09-30

Enhancements
- recall_memory: When `tags` are provided, merge results from `/recall` and `/memory/by-tag` for stronger coverage (dedupe by ID, sort by score, enforce `limit`).
- recall_memory: Added optional `tag_mode` (`any|all`) and `tag_match` (`exact|prefix`) parameters; forwarded to the AutoMem service when present.
- Client: Surfaces `tag_mode` and `tag_match` in results for clarity.
- Claude Code integration: Introduced profiles and lean defaults.
  - New CLI option: `npx @verygoodplugins/mcp-automem claude-code --profile <lean|extras>`.
  - Lean profile: quiet defaults, high-signal hooks only (git commit, build) and queue drain on Stop.
  - Extras profile: optional hooks (edit/test/deploy/search/error) and optional status line.
- Templates and docs: Sanitized project examples; added guidance for enabling optional hooks and customizing filters.
 - Templates: Standardized event time as top-level `timestamp` in hook outputs; removed month tags from default capture to avoid redundant time signals.

Changes
- Removed deprecated `search_by_tag` tool and handler; use `recall_memory` with `tags` (the MCP server now merges `/memory/by-tag` results automatically when tags are provided).

Notes
- Upstream recommendation: Update AutoMem `/recall` to apply tag filters at search-time in the vector branch using Qdrant `query_filter`, support `tag_mode` and `tag_match`, and add a tags-only fallback. This MCP already passes these parameters and will benefit automatically once deployed.

## 0.1.0 - 2025-09-22

Initial release
- MCP server exposing core AutoMem tools:
  - `store_memory`, `recall_memory`, `associate_memories`, `update_memory`, `delete_memory`, `check_database_health`.
- Node client wrapper for the AutoMem API.
- Baseline docs and quick start.
### Added
- **OpenAI Codex proactive rules + installer**:
  - New `codex` CLI command to install memory-first rules into `AGENTS.md`
  - Template: `templates/codex/memory-rules.md` with project/month variables
  - Example config: `templates/codex/config.toml`
  - Goal: give Codex similar proactive recall/store behavior as Cursor’s `.mdc` rules
