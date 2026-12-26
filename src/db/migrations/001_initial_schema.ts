import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('api_keys', (table) => {
    table.uuid('id').primary();
    table.string('name', 120).notNullable();
    table.string('key_prefix', 16).notNullable();
    table.string('key_hash', 64).notNullable().unique();
    table.boolean('is_active').notNullable().defaultTo(true);
    table.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.timestamp('revoked_at', { useTz: true }).nullable();
  });

  await knex.schema.createTable('authorized_domains', (table) => {
    table.uuid('id').primary();
    table.uuid('api_key_id').notNullable().references('id').inTable('api_keys').onDelete('CASCADE');
    table.string('domain', 255).notNullable();
    table.boolean('is_active').notNullable().defaultTo(true);
    table.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.unique(['api_key_id', 'domain']);
  });

  await knex.schema.createTable('emails', (table) => {
    table.uuid('tracking_id').primary();
    table.uuid('api_key_id').notNullable().references('id').inTable('api_keys');
    table.text('from_address').notNullable();
    table.jsonb('to_addresses').notNullable();
    table.jsonb('cc_addresses').notNullable().defaultTo('[]');
    table.integer('bcc_count').notNullable().defaultTo(0);
    table.string('subject', 255).notNullable();
    table.string('category', 20).notNullable().defaultTo('transacional');
    table.string('status', 20).notNullable();
    table.integer('attempt_count').notNullable().defaultTo(0);
    table.integer('max_attempts').notNullable().defaultTo(3);
    table.timestamp('next_retry_at', { useTz: true }).nullable();
    table.timestamp('scheduled_at', { useTz: true }).nullable();
    table.string('error_code', 64).nullable();
    table.text('error_message').nullable();
    table.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.timestamp('updated_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.timestamp('sent_at', { useTz: true }).nullable();
    table.timestamp('cancelled_at', { useTz: true }).nullable();
  });

  await knex.schema.createTable('email_payloads', (table) => {
    table
      .uuid('tracking_id')
      .primary()
      .references('tracking_id')
      .inTable('emails')
      .onDelete('CASCADE');
    table.text('body_text').nullable();
    table.text('body_html').nullable();
    table.jsonb('bcc_addresses').notNullable().defaultTo('[]');
    table.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
  });

  await knex.raw(
    "CREATE INDEX idx_emails_queue ON emails (status, scheduled_at, next_retry_at, created_at) WHERE status IN ('PENDENTE', 'AGENDADO')",
  );
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('email_payloads');
  await knex.schema.dropTableIfExists('emails');
  await knex.schema.dropTableIfExists('authorized_domains');
  await knex.schema.dropTableIfExists('api_keys');
}
