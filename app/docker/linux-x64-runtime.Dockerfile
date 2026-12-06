FROM mcr.microsoft.com/playwright:v1.63.0-noble@sha256:eff16c30e6f3f4af0a03fa4b706120d5e9b0891c344a27d64559aff5900a4a27

# The base image creates pwuser as 1001:1001. USER below names that uid
# numerically, so fail the build if the base image ever changes it.
RUN test "$(id -u pwuser):$(id -g pwuser)" = '1001:1001' \
	&& sed -i '/^Types: deb$/a Architectures: arm64' /etc/apt/sources.list.d/ubuntu.sources \
	&& printf '%s\n' \
		'Types: deb' \
		'URIs: http://archive.ubuntu.com/ubuntu/' \
		'Suites: noble noble-updates noble-backports noble-security' \
		'Components: main universe restricted multiverse' \
		'Architectures: amd64' \
		'Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg' \
		> /etc/apt/sources.list.d/ubuntu-amd64.sources \
	&& dpkg --add-architecture amd64 \
	&& apt-get update \
	&& apt-get install -y --no-install-recommends \
		libasound2t64:amd64 \
		libatk-bridge2.0-0t64:amd64 \
		libatk1.0-0t64:amd64 \
		libatspi2.0-0t64:amd64 \
		libc6:amd64 \
		libcairo2:amd64 \
		libcups2t64:amd64 \
		libdbus-1-3:amd64 \
		libdrm2:amd64 \
		libexpat1:amd64 \
		libgbm1:amd64 \
		libglib2.0-0t64:amd64 \
		libgtk-3-0t64:amd64 \
		libnss3:amd64 \
		libpango-1.0-0:amd64 \
		libsecret-1-0:amd64 \
		libuuid1:amd64 \
		libx11-6:amd64 \
		libx11-xcb1:amd64 \
		libxcb1:amd64 \
		libxcomposite1:amd64 \
		libxdamage1:amd64 \
		libxext6:amd64 \
		libxfixes3:amd64 \
		libxkbcommon0:amd64 \
		libxrandr2:amd64 \
		libxrender1:amd64 \
		libxshmfence1:amd64 \
		libxss1:amd64 \
		libxtst6:amd64 \
	&& rm -rf /var/lib/apt/lists/*

USER 1001
