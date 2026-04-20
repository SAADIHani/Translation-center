import os
import re
import shutil
import sqlite3
from datetime import datetime, timedelta


ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
DB_PATH = os.path.join(ROOT, 'translation_center.db')
STORAGE_DIR = os.path.join(ROOT, 'storage')
ASSET_DOC = os.path.join(ROOT, 'assets', 'cars_2_pages.docx')

CLIENTS = [
    'Atlas Motors', 'Cedars Legal', 'Northline Trade', 'Blue Dune Clinic', 'Sahara Logistics',
    'Orion Finance', 'Mistral Export', 'Numidia Pharma', 'Apex Consulting', 'Desert Energy',
    'El Manar School', 'Medina Foods', 'Transit Maghreb', 'Nova Projects', 'Golden Palm Travel',
    'Harmony Health', 'Carthage Media', 'Smart Build', 'Pearl Shipping', 'Riviera Textile',
]

LANGUAGE_PAIRS = [
    ('English', 'French'),
    ('French', 'English'),
    ('English', 'Arabic'),
    ('Arabic', 'English'),
    ('French', 'Arabic'),
    ('Arabic', 'French'),
    ('English', 'Spanish'),
    ('Spanish', 'English'),
]

STATUSES = (
    ['received'] * 8 +
    ['advance_paid'] * 7 +
    ['assigned'] * 8 +
    ['in_progress'] * 8 +
    ['in_review'] * 6 +
    ['validating'] * 4 +
    ['validated'] * 5 +
    ['returned'] * 3 +
    ['cancelled'] * 1
)


def sanitize(value):
    value = re.sub(r'[^a-z0-9_\-]+', '_', value.lower())
    value = re.sub(r'_+', '_', value).strip('_')
    return value[:60]


def iso_days_ago(days, hour=10):
    dt = datetime.now() - timedelta(days=days)
    dt = dt.replace(hour=hour, minute=0, second=0, microsecond=0)
    return dt.isoformat()


def iso_days_from_now(days, hour=17):
    dt = datetime.now() + timedelta(days=days)
    dt = dt.replace(hour=hour, minute=0, second=0, microsecond=0)
    return dt.isoformat()


def ensure_dir(path):
    os.makedirs(path, exist_ok=True)


def make_placeholder_translated(path, client_name, source_language, target_language):
    with open(path, 'w', encoding='utf-8') as f:
        f.write('\n'.join([
            'Translation Center Test File',
            f'Client: {client_name}',
            f'Languages: {source_language} -> {target_language}',
            '',
            'Placeholder translated content for workflow testing.'
        ]))


ADMIN_FALLBACK_HASH = '$2b$10$Do9ZjDXywTYhizwVBbT9P.H7w.tXe9s3Pkm2lR1bJ894sC/qpIqYy'


def main():
    if not os.path.exists(ASSET_DOC):
        raise FileNotFoundError(ASSET_DOC)

    ensure_dir(STORAGE_DIR)
    conn = sqlite3.connect(DB_PATH)
    cur = conn.cursor()

    post_map = {name: post_id for post_id, name in cur.execute('SELECT id, name FROM posts')}

    existing_admin = cur.execute('SELECT password_hash FROM users WHERE email=?', ('admin@tc.local',)).fetchone()
    shared_hash = existing_admin[0] if existing_admin and existing_admin[0].startswith('$2') else ADMIN_FALLBACK_HASH

    def upsert_user(name, email, role, post_name, password, preferred_language='en'):
        row = cur.execute('SELECT id FROM users WHERE email=?', (email.lower(),)).fetchone()
        password_hash = shared_hash if password in ('admin123', 'reception123', 'translator123', 'senior123') else shared_hash
        now = datetime.now().isoformat()
        if row:
            cur.execute(
                'UPDATE users SET name=?, role=?, post_id=?, password_hash=?, preferred_language=?, is_active=1 WHERE id=?',
                (name, role, post_map[post_name], password_hash, preferred_language, row[0])
            )
            return row[0]
        cur.execute(
            'INSERT INTO users (name, email, password_hash, role, post_id, preferred_language, is_active, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)',
            (name, email.lower(), password_hash, role, post_map[post_name], preferred_language, now)
        )
        return cur.lastrowid

    admin_id = upsert_user('Admin', 'admin@tc.local', 'admin', 'Reception', 'admin123')
    reception_id = upsert_user('Reception Test', 'reception@tc.local', 'reception', 'Reception', 'reception123')
    translators = [
        upsert_user('Translator A', 'translator.a@tc.local', 'translator', 'Translation A', 'translator123'),
        upsert_user('Translator B', 'translator.b@tc.local', 'translator', 'Translation B', 'translator123'),
        upsert_user('Translator C', 'translator.c@tc.local', 'translator', 'Translation C', 'translator123'),
    ]
    seniors = [
        upsert_user('Senior A', 'senior.a@tc.local', 'senior', 'Validation A', 'senior123'),
        upsert_user('Senior B', 'senior.b@tc.local', 'senior', 'Validation B', 'senior123'),
    ]

    seeded = cur.execute("SELECT id, storage_path FROM tasks WHERE client_name LIKE 'Seed Client %'").fetchall()
    for task_id, storage_path in seeded:
        cur.execute('DELETE FROM refunds WHERE task_id=?', (task_id,))
        cur.execute('DELETE FROM payments WHERE task_id=?', (task_id,))
        cur.execute('DELETE FROM feedback WHERE task_id=?', (task_id,))
        cur.execute('DELETE FROM alerts WHERE task_id=?', (task_id,))
        cur.execute('DELETE FROM task_history WHERE task_id=?', (task_id,))
        cur.execute('DELETE FROM task_files WHERE task_id=?', (task_id,))
        cur.execute('DELETE FROM tasks WHERE id=?', (task_id,))
        if storage_path:
            shutil.rmtree(os.path.join(ROOT, storage_path), ignore_errors=True)

    cur.execute('DELETE FROM sessions')

    for i in range(50):
        status = STATUSES[i]
        client_name = f'Seed Client {str(i + 1).zfill(2)} - {CLIENTS[i % len(CLIENTS)]}'
        source_language, target_language = LANGUAGE_PAIRS[i % len(LANGUAGE_PAIRS)]
        creator_id = admin_id if i % 3 == 0 else reception_id
        translator_id = translators[i % len(translators)]
        senior_id = seniors[i % len(seniors)]
        created_at = iso_days_ago(55 - i, 9 + (i % 7))
        updated_at = iso_days_ago(max(0, 28 - i), 15)
        deadline = iso_days_ago((i % 8) + 1, 17) if status == 'validated' else iso_days_from_now((i % 14) - 4, 17)
        advance_amount = 1200 + (i * 135)
        advance_confirmed = 0 if status == 'received' else 1
        assigned_to = translator_id if status in ('assigned', 'in_progress', 'in_review', 'validating', 'validated', 'returned') else None
        validated_by = senior_id if status in ('validating', 'validated') else None
        cancel_reason = 'Client requested cancellation for test scenario' if status == 'cancelled' else None

        cur.execute(
            'INSERT INTO tasks (client_name, source_language, target_language, deadline, notes, advance_amount, advance_confirmed, status, assigned_to, validated_by, created_by, storage_path, cancel_reason, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            (
                client_name,
                source_language,
                target_language,
                deadline,
                f'Seeded task {i + 1} for workflow testing using the shared Word asset.',
                advance_amount,
                advance_confirmed,
                status,
                assigned_to,
                validated_by,
                creator_id,
                None,
                cancel_reason,
                created_at,
                updated_at,
            )
        )
        task_id = cur.lastrowid
        padded = str(task_id).zfill(4)
        folder_name = f'{padded}_{sanitize(client_name)}_{sanitize(source_language)}_{sanitize(target_language)}'
        client_folder = os.path.join(STORAGE_DIR, sanitize(client_name))
        task_folder = os.path.join(client_folder, folder_name)
        original_folder = os.path.join(task_folder, 'original')
        new_folder = os.path.join(task_folder, 'new')
        ensure_dir(original_folder)
        ensure_dir(new_folder)

        storage_path = os.path.join('storage', sanitize(client_name), folder_name)
        cur.execute('UPDATE tasks SET storage_path=? WHERE id=?', (storage_path, task_id))

        original_name = 'cars_2_pages.docx'
        shutil.copyfile(ASSET_DOC, os.path.join(original_folder, original_name))
        cur.execute('INSERT INTO task_files (task_id, file_type, file_name, file_path, uploaded_by, uploaded_at) VALUES (?, ?, ?, ?, ?, ?)',
                    (task_id, 'original', original_name, os.path.join(storage_path, 'original', original_name), creator_id, created_at))
        cur.execute('INSERT INTO task_history (task_id, changed_by, old_status, new_status, note, changed_at) VALUES (?, ?, ?, ?, ?, ?)',
                    (task_id, creator_id, None, 'received', 'Task created', created_at))

        if advance_confirmed:
            paid_at = iso_days_ago(max(0, 40 - i), 10)
            cur.execute('INSERT INTO payments (task_id, amount, confirmed_by, confirmed_at) VALUES (?, ?, ?, ?)',
                        (task_id, advance_amount, creator_id, paid_at))
            cur.execute('INSERT INTO task_history (task_id, changed_by, old_status, new_status, note, changed_at) VALUES (?, ?, ?, ?, ?, ?)',
                        (task_id, creator_id, 'received', 'advance_paid', f'Advance payment confirmed: {advance_amount}', paid_at))

        if assigned_to:
            assigned_at = iso_days_ago(max(0, 32 - i), 11)
            cur.execute('INSERT INTO task_history (task_id, changed_by, old_status, new_status, note, changed_at) VALUES (?, ?, ?, ?, ?, ?)',
                        (task_id, creator_id, 'advance_paid', 'assigned', f'Assigned to user {assigned_to}', assigned_at))
            cur.execute('INSERT INTO alerts (task_id, alert_type, resolved, created_at) VALUES (?, ?, 0, ?)',
                        (task_id, 'assignment', assigned_at))

        if status in ('in_progress', 'in_review', 'validating', 'validated', 'returned'):
            translated_name = 'translated.docx'
            translated_dest = os.path.join(new_folder, translated_name)
            make_placeholder_translated(translated_dest, client_name, source_language, target_language)
            cur.execute('INSERT INTO task_files (task_id, file_type, file_name, file_path, uploaded_by, uploaded_at) VALUES (?, ?, ?, ?, ?, ?)',
                        (task_id, 'translated', translated_name, os.path.join(storage_path, 'new', translated_name), translator_id, updated_at))

        if status in ('in_progress', 'in_review', 'validating', 'validated', 'returned'):
            started_at = iso_days_ago(max(0, 25 - i), 12)
            cur.execute('INSERT INTO task_history (task_id, changed_by, old_status, new_status, note, changed_at) VALUES (?, ?, ?, ?, ?, ?)',
                        (task_id, translator_id, 'assigned', 'in_progress', 'Translator started work', started_at))

        if status in ('in_review', 'validating', 'validated', 'returned'):
            submitted_at = iso_days_ago(max(0, 18 - i), 13)
            cur.execute('INSERT INTO task_history (task_id, changed_by, old_status, new_status, note, changed_at) VALUES (?, ?, ?, ?, ?, ?)',
                        (task_id, translator_id, 'in_progress', 'in_review', 'Submitted for review', submitted_at))

        if status in ('validating', 'validated'):
            claimed_at = iso_days_ago(max(0, 12 - i), 14)
            cur.execute('INSERT INTO task_history (task_id, changed_by, old_status, new_status, note, changed_at) VALUES (?, ?, ?, ?, ?, ?)',
                        (task_id, senior_id, 'in_review', 'validating', f'Claimed by senior {senior_id}', claimed_at))

        if status == 'validated':
            approved_at = iso_days_ago(max(0, 5 - (i % 4)), 15)
            cur.execute('INSERT INTO task_history (task_id, changed_by, old_status, new_status, note, changed_at) VALUES (?, ?, ?, ?, ?, ?)',
                        (task_id, senior_id, 'validating', 'validated', 'Approved by senior translator', approved_at))

        if status == 'returned':
            returned_at = iso_days_ago(max(0, 4 - (i % 3)), 16)
            cur.execute('INSERT INTO task_history (task_id, changed_by, old_status, new_status, note, changed_at) VALUES (?, ?, ?, ?, ?, ?)',
                        (task_id, senior_id, 'validating', 'returned', 'Returned: terminology and formatting adjustments needed', returned_at))
            cur.execute('INSERT INTO feedback (task_id, from_user_id, message, created_at) VALUES (?, ?, ?, ?)',
                        (task_id, senior_id, 'Please revise terminology consistency and fix table formatting.', returned_at))
            cur.execute('INSERT INTO alerts (task_id, alert_type, resolved, created_at) VALUES (?, ?, 0, ?)',
                        (task_id, 'feedback', returned_at))

        if status == 'cancelled':
            cancelled_at = iso_days_ago(2, 16)
            cur.execute('INSERT INTO task_history (task_id, changed_by, old_status, new_status, note, changed_at) VALUES (?, ?, ?, ?, ?, ?)',
                        (task_id, reception_id, 'advance_paid', 'cancelled', 'Cancelled: Client requested cancellation for test scenario', cancelled_at))
            cur.execute('INSERT INTO refunds (task_id, amount, reason, refunded_by, refunded_at) VALUES (?, ?, ?, ?, ?)',
                        (task_id, advance_amount, 'Client requested cancellation for test scenario', reception_id, cancelled_at))

    conn.commit()

    total = cur.execute("SELECT COUNT(*) FROM tasks WHERE client_name LIKE 'Seed Client %'").fetchone()[0]
    print('Seed complete')
    print(f'Tasks created: {total}')
    print('Credentials:')
    print('  admin@tc.local / admin123')
    print('  reception@tc.local / admin123')
    print('  translator.a@tc.local / admin123')
    print('  translator.b@tc.local / admin123')
    print('  translator.c@tc.local / admin123')
    print('  senior.a@tc.local / admin123')
    print('  senior.b@tc.local / admin123')

    conn.close()


if __name__ == '__main__':
    main()
