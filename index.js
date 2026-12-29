const fs = require('node:fs');
const path = require('node:path');
const {
  ActionRowBuilder,
  ApplicationIntegrationType,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  Client,
  Events,
  GatewayIntentBits,
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
} = require('discord.js');

// Load .env for local runs only. On the host, variables come from the host settings.
const ENV_FILE = path.join(__dirname, '.env');
if (fs.existsSync(ENV_FILE) && typeof process.loadEnvFile === 'function') {
  process.loadEnvFile(ENV_FILE);
}

const ALLOWED_USER_IDS = new Set(['853997555649347606', '758867132896510002']);
const GWM_ALLOWED_USER_IDS = new Set([
  '853997555649347606',
  '758867132896510002',
  '1576362126254149636',
  '1235064624462696491',
  '793732587973246986',
  '1547068639587606558',
]);
const REQUIRED_MEMBER_ID = '853997555649347606';
const DEFAULT_ANNOUNCEMENTS_ROLE_NAME = 'Announcements';
const DM_PAUSE_MS = 1500;
const GUILD_CHECK_INTERVAL_MS = 60 * 60 * 1000;

const ROLES_FILE = path.join(__dirname, 'roles.json');

function loadRoleSettings() {
  try {
    return JSON.parse(fs.readFileSync(ROLES_FILE, 'utf8'));
  } catch (error) {
    return {};
  }
}

function saveRoleSettings(settings) {
  fs.writeFileSync(ROLES_FILE, JSON.stringify(settings, null, 2));
}

// guildId -> roleId for the role that ?gwm sends DMs to.
const announcementRoleIds = loadRoleSettings();

function getAnnouncementRole(guild) {
  const roleId = announcementRoleIds[guild.id];
  if (roleId) {
    const configured = guild.roles.cache.get(roleId);
    if (configured) return configured;
  }
  return guild.roles.cache.find(
    (r) => r.name.toLowerCase() === DEFAULT_ANNOUNCEMENTS_ROLE_NAME.toLowerCase(),
  );
}

const commands = [
  new SlashCommandBuilder().setName('ping').setDescription('Check that the bot is awake'),
  new SlashCommandBuilder().setName('hello').setDescription('Say hello to the bot'),
  new SlashCommandBuilder()
    .setName('roll')
    .setDescription('Roll a dice')
    .addIntegerOption((option) =>
      option.setName('sides').setDescription('Number of sides (default 6)').setMinValue(2).setMaxValue(1000),
    ),
  new SlashCommandBuilder()
    .setName('say')
    .setDescription('Make the bot send a message')
    .addStringOption((option) =>
      option.setName('message').setDescription('The text to send').setRequired(true).setMaxLength(2000),
    )
    .addUserOption((option) =>
      option.setName('user').setDescription('Optional: send it as a DM to this user instead of here'),
    ),
];

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers,
  ],
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function hasRequiredMember(guild) {
  try {
    await guild.members.fetch(REQUIRED_MEMBER_ID);
    return true;
  } catch (error) {
    return false;
  }
}

async function leaveIfRequiredMemberMissing(guild) {
  if (await hasRequiredMember(guild)) return;
  console.log(`Required member ${REQUIRED_MEMBER_ID} is not in "${guild.name}" (${guild.id}). Leaving.`);
  try {
    await guild.leave();
  } catch (error) {
    console.error(`Could not leave "${guild.name}":`, error);
  }
}

async function checkAllGuilds() {
  for (const guild of client.guilds.cache.values()) {
    await leaveIfRequiredMemberMissing(guild);
  }
}

client.once(Events.ClientReady, async (readyClient) => {
  console.log(`Logged in as ${readyClient.user.tag}`);
  try {
    // Show the commands in servers, in DMs with the bot, and in private DMs
    // where the user installed the app.
    await readyClient.application.commands.set(
      commands.map((command) => ({
        ...command.toJSON(),
        integration_types: [ApplicationIntegrationType.GuildInstall, ApplicationIntegrationType.UserInstall],
        contexts: [
          InteractionContextType.Guild,
          InteractionContextType.BotDM,
          InteractionContextType.PrivateChannel,
        ],
      })),
    );
    console.log('Slash commands are ready.');
  } catch (error) {
    console.error('Could not set slash commands:', error);
  }

  await checkAllGuilds();
  setInterval(() => {
    checkAllGuilds().catch((error) => console.error('Hourly guild check failed:', error));
  }, GUILD_CHECK_INTERVAL_MS);
});

client.on(Events.GuildCreate, async (guild) => {
  await leaveIfRequiredMemberMissing(guild);
});

client.on(Events.GuildMemberAdd, async (member) => {
  if (member.id === REQUIRED_MEMBER_ID) return;
  await leaveIfRequiredMemberMissing(member.guild);
});

client.on(Events.GuildMemberRemove, async (member) => {
  if (member.id !== REQUIRED_MEMBER_ID) return;
  const guild = member.guild;
  console.log(`Required member ${REQUIRED_MEMBER_ID} left "${guild.name}" (${guild.id}). Leaving.`);
  try {
    await guild.leave();
  } catch (error) {
    console.error(`Could not leave "${guild.name}":`, error);
  }
});

client.on(Events.InteractionCreate, async (interaction) => {
  if (!interaction.isChatInputCommand()) return;

  try {
    if (interaction.commandName === 'ping') {
      await interaction.reply('Pong!');
    } else if (interaction.commandName === 'hello') {
      await interaction.reply(`Hello, ${interaction.user.username}!`);
    } else if (interaction.commandName === 'roll') {
      const sides = interaction.options.getInteger('sides') ?? 6;
      const result = Math.floor(Math.random() * sides) + 1;
      await interaction.reply(`You rolled a ${result} (d${sides}).`);
    } else if (interaction.commandName === 'say') {
      const text = interaction.options.getString('message');
      const target = interaction.options.getUser('user');
      if (target) {
        try {
          await target.send(text);
          await interaction.reply({
            content: `Sent a DM to ${target.username}.`,
            flags: MessageFlags.Ephemeral,
          });
        } catch (error) {
          await interaction.reply({
            content: 'I could not send a DM to that user. Their DMs may be closed.',
            flags: MessageFlags.Ephemeral,
          });
        }
      } else if (!interaction.guild) {
        // DM or group DM: reply with the text so it shows in that chat.
        await interaction.reply(text);
      } else {
        await interaction.channel.send(text);
        await interaction.reply({ content: 'Sent.', flags: MessageFlags.Ephemeral });
      }
    }
  } catch (error) {
    console.error('Command failed:', error);
  }
});

async function handleSetRole(message, arg) {
  if (!arg) {
    const role = getAnnouncementRole(message.guild);
    const configured = Boolean(announcementRoleIds[message.guild.id]);
    await message.reply(
      role
        ? `Current announcements role: ${role.name} (${configured ? 'set by command' : 'default name'}). Use \`?setrole <role name or @role>\` to change it.`
        : `No announcements role is set. Use \`?setrole <role name or @role>\` to set one.`,
    );
    return;
  }

  if (['clear', 'reset', 'none'].includes(arg.toLowerCase())) {
    delete announcementRoleIds[message.guild.id];
    saveRoleSettings(announcementRoleIds);
    await message.reply(`Announcements role is reset to the default name "${DEFAULT_ANNOUNCEMENTS_ROLE_NAME}".`);
    return;
  }

  const mention = arg.match(/^<@&(\d+)>$/);
  let role = null;
  if (mention) {
    role = message.guild.roles.cache.get(mention[1]) ?? null;
  } else if (/^\d+$/.test(arg)) {
    role = message.guild.roles.cache.get(arg) ?? null;
  }
  if (!role) {
    role = message.guild.roles.cache.find((r) => r.name.toLowerCase() === arg.toLowerCase()) ?? null;
  }

  if (!role) {
    await message.reply(`I could not find a role named "${arg}".`);
    return;
  }

  announcementRoleIds[message.guild.id] = role.id;
  saveRoleSettings(announcementRoleIds);
  await message.reply(`Announcements role for this server is now "${role.name}".`);
}

async function handleGwm(message, text) {
  if (!text) {
    await message.reply('Use: `?gwm <message>`');
    return;
  }

  const role = getAnnouncementRole(message.guild);
  if (!role) {
    await message.reply(
      `I could not find the announcements role. Set it with \`?setrole <role name or @role>\`.`,
    );
    return;
  }

  let members;
  try {
    members = await message.guild.members.fetch();
  } catch (error) {
    console.error('Could not fetch members:', error);
    await message.reply('I could not get the member list of this server.');
    return;
  }

  const targets = members.filter((m) => !m.user.bot && m.roles.cache.has(role.id));
  if (targets.size === 0) {
    await message.reply(`No members have the "${role.name}" role.`);
    return;
  }

  const status = await message.reply(`Sending a DM to ${targets.size} member(s)...`);

  let sent = 0;
  let failed = 0;
  for (const member of targets.values()) {
    try {
      await member.send(text);
      sent++;
    } catch (error) {
      failed++;
    }
    await sleep(DM_PAUSE_MS);
  }

  await status.edit(`Done. Sent: ${sent}. Failed (DMs closed or other error): ${failed}.`);
}

async function handlePurify(message) {
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('purify_confirm').setLabel('Confirm').setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId('purify_cancel').setLabel('Cancel').setStyle(ButtonStyle.Secondary),
  );

  const prompt = await message.reply({
    content:
      'This will delete EVERY channel and EVERY role in this server. This cannot be undone. Click Confirm to continue.',
    components: [row],
  });

  let click;
  try {
    click = await prompt.awaitMessageComponent({
      filter: (i) => i.user.id === message.author.id,
      time: 60_000,
    });
  } catch (error) {
    await prompt.edit({ content: 'Confirmation timed out. Nothing was deleted.', components: [] }).catch(() => {});
    return;
  }

  if (click.customId !== 'purify_confirm') {
    await click.update({ content: 'Cancelled. Nothing was deleted.', components: [] });
    return;
  }

  await click.update({ content: 'Purifying server...', components: [] });

  const guild = message.guild;
  const roles = guild.roles.cache.filter((r) => r.id !== guild.id && !r.managed);
  const channels = guild.channels.cache;
  const currentChannelId = message.channelId;

  let rolesDeleted = 0;
  let rolesFailed = 0;
  const sortedRoles = [...roles.values()].sort((a, b) => b.position - a.position);
  for (const role of sortedRoles) {
    try {
      await role.delete('Purify command');
      rolesDeleted++;
    } catch (error) {
      rolesFailed++;
    }
  }

  let channelsDeleted = 0;
  let channelsFailed = 0;
  // Delete normal channels first, then categories, and the command channel last.
  const isLast = (c) => c.id === currentChannelId;
  const orderedChannels = [...channels.values()].sort((a, b) => {
    if (isLast(a)) return 1;
    if (isLast(b)) return -1;
    return (a.type === ChannelType.GuildCategory ? 1 : 0) - (b.type === ChannelType.GuildCategory ? 1 : 0);
  });

  for (const channel of orderedChannels) {
    try {
      await channel.delete('Purify command');
      channelsDeleted++;
    } catch (error) {
      channelsFailed++;
    }
  }

  console.log(
    `Purify in "${guild.name}" (${guild.id}) by ${message.author.id}: roles deleted ${rolesDeleted}, failed ${rolesFailed}; channels deleted ${channelsDeleted}, failed ${channelsFailed}.`,
  );
}

client.on(Events.MessageCreate, async (message) => {
  if (message.author.bot) return;

  const trimmed = message.content.trim();
  const lower = trimmed.toLowerCase();
  const isSetRole = lower === '?setrole' || lower.startsWith('?setrole ');
  const isGwm = lower === '?gwm' || lower.startsWith('?gwm ');
  const isPurify = lower === '?purify' || lower.startsWith('?purify ');
  if (!isSetRole && !isGwm && !isPurify) return;

  const allowedIds = isGwm ? GWM_ALLOWED_USER_IDS : ALLOWED_USER_IDS;
  if (!allowedIds.has(message.author.id)) {
    await message.reply('You cannot use this command.');
    return;
  }
  if (!message.guild) {
    await message.reply('Use this command in a server.');
    return;
  }

  if (isSetRole) {
    await handleSetRole(message, trimmed.slice('?setrole'.length).trim());
  } else if (isGwm) {
    await handleGwm(message, trimmed.slice('?gwm'.length).trim());
  } else if (isPurify) {
    await handlePurify(message);
  }
});

const token = process.env.DISCORD_TOKEN;
if (!token) {
  console.error('Missing DISCORD_TOKEN. Put your bot token in the .env file.');
  process.exit(1);
}

client.login(token);
