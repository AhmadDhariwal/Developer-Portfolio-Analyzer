const mongoose = require('mongoose');
const { resolveMongoUri, sanitizeMongoErrorMessage } = require('./mongoUriConfig');

const connectDB = async () => {
  try {
    const { uri } = resolveMongoUri(process.env);
    const conn = await mongoose.connect(uri, {
      serverSelectionTimeoutMS: 30000,
      socketTimeoutMS: 45000
    });
    console.log(`MongoDB Connected: ${conn.connection.host}`);
  } catch (error) {
    console.error(`Error connecting to MongoDB: ${sanitizeMongoErrorMessage(error)}`);
    process.exit(1);
  }
};

module.exports = connectDB;
