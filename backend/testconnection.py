import mysql.connector
from db_config import DB_CONFIG

try:
    connection = mysql.connector.connect(**DB_CONFIG)

    print("Successfully connected to MySQL!")

    connection.close()

except mysql.connector.Error as e:
    print("Error:", e)