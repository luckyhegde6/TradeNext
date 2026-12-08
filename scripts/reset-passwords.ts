import { hash } from 'bcryptjs';
import { db8 } from '../lib/prisma';
import { closeDb } from './close-db';

async function main() {
  try {
    const adminPlain = process.env.ADMIN_PASSWORD;
    const demoPlain = process.env.DEMO_PASSWORD;
    if (!adminPlain || !demoPlain) {
      throw new Error('ADMIN_PASSWORD and DEMO_PASSWORD must be set');
    }

    const adminPassword = await hash(adminPlain, 12);
    const demoPassword = await hash(demoPlain, 12);

    await db8.orm.public.User
      .where({ email: 'admin@tradenext6.app' })
      .update({ password: adminPassword });

    await db8.orm.public.User
      .where({ email: 'demo@tradenext6.app' })
      .update({ password: demoPassword });

    console.log('Passwords updated successfully!');
    // console.log('Admin: admin@tradenext6.app / ' + process.env.ADMIN_PASSWORD);
    // console.log('Demo: demo@tradenext6.app / ' + process.env.DEMO_PASSWORD);
  } catch (error) {
    console.error('Error:', error instanceof Error ? error.message : error);
  } finally {
    await closeDb();
  }
}

main();
