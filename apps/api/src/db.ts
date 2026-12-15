import mysql, { type Pool, type PoolConnection, type ResultSetHeader, type RowDataPacket } from "mysql2/promise";

export type Database = {
  query<T extends RowDataPacket[] | ResultSetHeader>(sql: string, values?: unknown[]): Promise<T>;
  transaction<T>(work: (connection: PoolConnection) => Promise<T>): Promise<T>;
  close(): Promise<void>;
};

export function createDatabase(databaseUrl: string): Database {
  const pool: Pool = mysql.createPool(databaseUrl);
  return {
    async query<T extends RowDataPacket[] | ResultSetHeader>(sql: string, values: any[] = []) {
      const [rows] = await pool.execute<T>(sql, values);
      return rows;
    },
    async transaction<T>(work: (connection: PoolConnection) => Promise<T>) {
      const connection = await pool.getConnection();
      try {
        await connection.beginTransaction();
        const result = await work(connection);
        await connection.commit();
        return result;
      } catch (error) {
        await connection.rollback();
        throw error;
      } finally {
        connection.release();
      }
    },
    close: () => pool.end(),
  };
}
