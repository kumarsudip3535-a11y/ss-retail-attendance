import { onSchedule } from 'firebase-functions/v2/scheduler'
import { logger } from 'firebase-functions'
import { v1 } from '@google-cloud/firestore'
import { getStorage } from 'firebase-admin/storage'

/**
 * Every night at 2 AM IST: exports the whole Firestore database (employees,
 * attendance, expenses, advances, payroll, tracking) to the project's own
 * storage bucket under backups/<date>/. Clients cannot reach that folder
 * (storage.rules denies everything outside the two app paths), so only
 * this function and project owners can read the backups.
 *
 * To restore: Google Cloud Console → Firestore → Import/Export → Import,
 * pick the backups/<date> folder.
 */
export const firestoreDailyBackup = onSchedule(
  { schedule: '0 2 * * *', timeZone: 'Asia/Kolkata', region: 'us-central1', timeoutSeconds: 300 },
  async () => {
    const projectId = process.env.GCLOUD_PROJECT
    if (!projectId) throw new Error('GCLOUD_PROJECT is not set')
    const bucket = getStorage().bucket().name
    const day = new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10)
    const client = new v1.FirestoreAdminClient()
    const [operation] = await client.exportDocuments({
      name: client.databasePath(projectId, '(default)'),
      outputUriPrefix: `gs://${bucket}/backups/${day}`,
      collectionIds: [],
    })
    logger.info('Firestore backup started', { bucket, day, operation: operation.name })
  }
)
