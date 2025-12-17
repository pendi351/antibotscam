import 'dotenv/config'

export const CONFIG = {
    token: process.env.DISCORD_TOKEN || '',
    guildId: process.env.DISCORD_GUILD_ID || '',

    // Categoría donde Ticket King crea tickets
    ticketsCategoryId: process.env.TICKETS_CATEGORY_ID || '1424412059361214635',

    // Canal para logs de cambios manuales
    ticketsLogChannelId: process.env.TICKETS_LOG_CHANNEL_ID || '1442717733140697128',

    // Rol que SIEMPRE puede ver los tickets
    alwaysVisibleRoleId: process.env.ALWAYS_VISIBLE_ROLE_ID || '1421330785738166302',

    // opcional: filtrar solo a Ticket King por ID
    ticketKingBotId: process.env.TICKET_KING_BOT_ID || '',
}

if (!CONFIG.token) {
    console.error('Falta DISCORD_TOKEN en .env')
    process.exit(1)
}
