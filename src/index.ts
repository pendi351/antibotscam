import {
    Client,
    GatewayIntentBits,
    Partials,
    ChannelType,
    PermissionsBitField,
    EmbedBuilder,
    AuditLogEvent,
    type TextChannel,
    type Message,
} from 'discord.js'
import { CONFIG } from './config'

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.GuildModeration,
    ],
    partials: [Partials.Channel, Partials.Message],
})

/**
 * Checkpoint de permisos originales (como Ticket King lo creó)
 * channelId -> overwrites originales serializados
 */
const permissionCheckpoints = new Map<
    string,
    { id: string; type: number; allow: bigint; deny: bigint }[]
>()

/**
 * Para no loguear cambios hechos por el bot
 */
const botInternalEdits = new Set<string>()

/**
 * Participantes detectados por ticket (VALIDOS en guild)
 * channelId -> Set(userId)
 */
const ticketParticipants = new Map<string, Set<string>>()

/**
 * Tickets ya ocultados
 */
const hiddenTickets = new Set<string>()


// ---------------- Utils ----------------

/** Junta texto de embeds */
function embedsToText(msg: Message): string {
    return msg.embeds
        .map(e =>
            [
                e.title ?? '',
                e.description ?? '',
                ...(e.fields?.map(f => `${f.name} ${f.value}`) ?? []),
                e.footer?.text ?? '',
            ].join('\n')
        )
        .join('\n')
}

/**
 * Saca IDs mencionados desde:
 *  - msg.mentions.users (menciones reales)
 *  - embeds con <@id>
 */
function extractMentionedUsers(msg: Message): string[] {
    const ids = new Set<string>()

    for (const [uid] of msg.mentions.users) ids.add(uid)

    const emb = embedsToText(msg)
    const regex = /<@!?(\d{17,20})>/g
    let m: RegExpExecArray | null
    while ((m = regex.exec(emb)) !== null) {
        ids.add(m[1])
    }

    return [...ids]
}

/** Devuelve solo participantes válidos (miembros reales del guild) */
async function resolveValidParticipants(ch: TextChannel, raw: Set<string>) {
    const valid = new Set<string>()
    for (const uid of raw) {
        const mem = await ch.guild.members.fetch(uid).catch(() => null)
        if (mem) valid.add(mem.id)
    }
    return valid
}

/** Obtiene rol fijo real, si no existe => null */
async function resolveFixedRole(ch: TextChannel) {
    return (
        ch.guild.roles.cache.get(CONFIG.alwaysVisibleRoleId) ||
        (await ch.guild.roles.fetch(CONFIG.alwaysVisibleRoleId).catch(() => null))
    )
}


// ---------------- Core behavior ----------------

/**
 * Oculta ticket reemplazando TODOS los overwrites:
 * deja solo:
 * - deny @everyone
 * - allow rol fijo
 * - allow participantes
 * - allow bot
 */
async function hideTicketChannel(ch: TextChannel, rawParticipants: Set<string>) {
    const fixedRole = await resolveFixedRole(ch)
    if (!fixedRole) {
        console.log(
            `⚠️ Rol fijo ${CONFIG.alwaysVisibleRoleId} NO existe. No oculto #${ch.name}.`
        )
        return
    }

    const participants = await resolveValidParticipants(ch, rawParticipants)
    if (participants.size === 0) {
        console.log(`⚠️ No hay participantes válidos en #${ch.name}. No oculto.`)
        return
    }

    const overwrites: any[] = []

    // 1) negar a todos
    overwrites.push({
        id: ch.guild.roles.everyone.id,
        deny: [PermissionsBitField.Flags.ViewChannel],
    })

    // 2) rol fijo siempre visible
    overwrites.push({
        id: fixedRole.id,
        allow: [
            PermissionsBitField.Flags.ViewChannel,
            PermissionsBitField.Flags.SendMessages,
            PermissionsBitField.Flags.ReadMessageHistory,
            PermissionsBitField.Flags.UseApplicationCommands,
            PermissionsBitField.Flags.EmbedLinks,
            PermissionsBitField.Flags.AttachFiles,
            PermissionsBitField.Flags.AddReactions,
        ],
    })

    // 3) participantes válidos
    for (const uid of participants) {
        overwrites.push({
            id: uid,
            allow: [
                PermissionsBitField.Flags.ViewChannel,
                PermissionsBitField.Flags.SendMessages,
                PermissionsBitField.Flags.ReadMessageHistory,
                PermissionsBitField.Flags.UseApplicationCommands,
                PermissionsBitField.Flags.EmbedLinks,
                PermissionsBitField.Flags.AttachFiles,
                PermissionsBitField.Flags.AddReactions,
            ],
        })
    }

    // 4) bot
    overwrites.push({
        id: client.user!.id,
        allow: [
            PermissionsBitField.Flags.ViewChannel,
            PermissionsBitField.Flags.SendMessages,
            PermissionsBitField.Flags.ManageChannels,
            PermissionsBitField.Flags.ReadMessageHistory,
            PermissionsBitField.Flags.UseApplicationCommands,
        ],
    })

    botInternalEdits.add(ch.id)
    await ch.permissionOverwrites.set(overwrites, 'Auto ocultar ticket')
    botInternalEdits.delete(ch.id)

    hiddenTickets.add(ch.id)
    ticketParticipants.set(ch.id, participants)

    console.log(
        `✅ Ticket ocultado #${ch.name}. Permitidos: rol fijo ${fixedRole.id} + ${[
            ...participants,
        ].join(', ')}`
    )
}

/**
 * Si ya está oculto, añade participantes nuevos mencionados por Ticket King.
 */
async function addParticipantsToHiddenTicket(ch: TextChannel, newIds: string[]) {
    const toAdd: string[] = []

    for (const uid of newIds) {
        const mem = await ch.guild.members.fetch(uid).catch(() => null)
        if (mem) toAdd.push(mem.id)
    }
    if (toAdd.length === 0) return

    botInternalEdits.add(ch.id)
    for (const uid of toAdd) {
        await ch.permissionOverwrites.edit(
            uid,
            {
                ViewChannel: true,
                SendMessages: true,
                ReadMessageHistory: true,
                UseApplicationCommands: true,
                EmbedLinks: true,
                AttachFiles: true,
                AddReactions: true,
            },
            { reason: 'Auto add participant (Ticket King mention)' }
        )
    }
    botInternalEdits.delete(ch.id)

    const participants = ticketParticipants.get(ch.id) || new Set<string>()
    for (const uid of toAdd) participants.add(uid)
    ticketParticipants.set(ch.id, participants)

    console.log(`➕ Nuevos participantes agregados en #${ch.name}: ${toAdd.join(', ')}`)
}


// =======================================================
// 1) Nuevo ticket => esperar 5s => detectar participantes => checkpoint => ocultar
// =======================================================
client.on('channelCreate', async (channel) => {
    try {
        if (channel.type !== ChannelType.GuildText) return
        if (channel.parentId !== CONFIG.ticketsCategoryId) return

        console.log(`📌 Ticket nuevo detectado: #${channel.name} (${channel.id})`)

        setTimeout(async () => {
            try {
                const ch = await channel.fetch()
                if (ch.type !== ChannelType.GuildText) return

                const messages = await ch.messages.fetch({ limit: 25 })

                const rawParticipants = new Set<string>()
                for (const msg of messages.values()) {
                    if (!msg.author.bot) continue
                    for (const uid of extractMentionedUsers(msg)) rawParticipants.add(uid)
                }

                if (rawParticipants.size === 0) {
                    console.log(`⚠️ No encontré menciones en #${ch.name}. No se oculta.`)
                    return
                }

                // Guardar checkpoint original
                const prevOverwrites = ch.permissionOverwrites.cache.map(ow => ({
                    id: ow.id,
                    type: ow.type,
                    allow: ow.allow.bitfield,
                    deny: ow.deny.bitfield,
                }))
                permissionCheckpoints.set(ch.id, prevOverwrites)

                await hideTicketChannel(ch, rawParticipants)
            } catch (err) {
                console.error('❌ Error ocultando ticket:', err)
            }
        }, 5000)
    } catch (e) {
        console.error('❌ channelCreate error:', e)
    }
})


// =======================================================
// 2) Mensajes Ticket King:
//    - /liberar => esperar 1-2s => RE-OCULTAR forzado (quita defaults)
//    - /reclamar => re-ocultar usando SET guardado
//    - menciones nuevas => agregar a participantes
// =======================================================
client.on('messageCreate', async (msg) => {
    try {
        if (!msg.inGuild()) return
        if (msg.channel.type !== ChannelType.GuildText) return
        if (msg.channel.parentId !== CONFIG.ticketsCategoryId) return

        // solo bots (Ticket King)
        if (!msg.author.bot) return
        if (CONFIG.ticketKingBotId && msg.author.id !== CONFIG.ticketKingBotId) return

        const content = (msg.content || '').toLowerCase()
        const embedsText = embedsToText(msg).toLowerCase()
        const ch = msg.channel as TextChannel

        const isLiberar =
            content.includes('/liberar') ||
            content.includes('ticket king | /liberar') ||
            embedsText.includes('/liberar') ||
            embedsText.includes('liberar') ||
            embedsText.includes('ticket liberado')

        const isReclamar =
            content.includes('/reclamar') ||
            content.includes('ticket king | /reclamar') ||
            embedsText.includes('/reclamar') ||
            embedsText.includes('reclamado') ||
            embedsText.includes('ticket reclamado')

        // ====== Siempre sumar menciones nuevas al SET guardado ======
        const mentioned = extractMentionedUsers(msg)
        const participants = ticketParticipants.get(ch.id) || new Set<string>()
        const newOnes: string[] = []

        for (const uid of mentioned) {
            if (!participants.has(uid)) {
                participants.add(uid)
                newOnes.push(uid)
            }
        }
        ticketParticipants.set(ch.id, participants)

        // ====== /liberar => esperar 1-2s y re-ocultar forzado ======
        if (isLiberar) {
            console.log(
                `🔓 /liberar detectado en #${ch.name}. Esperando 1.5s para re-ocultar y quitar defaults...`
            )

            setTimeout(async () => {
                try {
                    const latest = await ch.fetch()
                    const safeParticipants = ticketParticipants.get(latest.id) || participants

                    await hideTicketChannel(latest, safeParticipants)
                    console.log(`🔒 Re-ocultado post-/liberar en #${latest.name}`)
                } catch (e) {
                    console.error('❌ Error re-ocultando post-/liberar:', e)
                }
            }, 1500)

            return
        }

        // ====== /reclamar => re-ocultar usando SET guardado ======
        if (isReclamar) {
            console.log(
                `🔒 /reclamar detectado en #${ch.name} -> re-ocultando con participantes guardados.`
            )
            await hideTicketChannel(ch, participants)
            return
        }

        // ====== Si está oculto y hay nuevos => darles permisos ======
        if (hiddenTickets.has(ch.id) && newOnes.length > 0) {
            await addParticipantsToHiddenTicket(ch, newOnes)
        }
    } catch (e) {
        console.error('❌ messageCreate ticket handler error:', e)
    }
})


// ===================================================
// 3) Log si alguien (no bot) cambia permisos del ticket
// ===================================================
client.on('channelUpdate', async (oldCh, newCh) => {
    try {
        if (newCh.type !== ChannelType.GuildText) return
        if (newCh.parentId !== CONFIG.ticketsCategoryId) return
        if (oldCh.type !== ChannelType.GuildText) return

        if (botInternalEdits.has(newCh.id)) return

        const oldOW = oldCh.permissionOverwrites.cache
        const newOW = newCh.permissionOverwrites.cache

        let changed = false
        if (oldOW.size !== newOW.size) changed = true
        else {
            for (const [id, o] of oldOW) {
                const n = newOW.get(id)
                if (!n) { changed = true; break }
                if (
                    o.allow.bitfield !== n.allow.bitfield ||
                    o.deny.bitfield !== n.deny.bitfield
                ) {
                    changed = true
                    break
                }
            }
        }
        if (!changed) return

        const logs = await newCh.guild.fetchAuditLogs({
            type: AuditLogEvent.ChannelUpdate,
            limit: 5,
        })

        const entry = logs.entries.find(e => e.target?.id === newCh.id)
        const executor = entry?.executor
        if (!executor) return
        if (executor.id === client.user?.id) return

        const logChannel = await newCh.guild.channels
            .fetch(CONFIG.ticketsLogChannelId)
            .catch(() => null)

        if (!logChannel || logChannel.type !== ChannelType.GuildText) return

        const embed = new EmbedBuilder()
            .setTitle('⚠️ Cambio manual de permisos en ticket')
            .setDescription(
                `**Ticket:** ${newCh.toString()}\n` +
                `**Usuario:** ${executor.toString()} (${executor.tag})\n` +
                `**Acción:** modificó overwrites/permisos`
            )
            .setTimestamp(new Date())

        await logChannel.send({ embeds: [embed] })
    } catch (e) {
        console.error('❌ channelUpdate log error:', e)
    }
})


// ==============================
// Ready
// ==============================
client.once('clientReady', () => {
    console.log(`🤖 Bot listo como ${client.user?.tag}`)
})

client.login(CONFIG.token)
