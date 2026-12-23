const mongoose = require('mongoose');
const { Schema } = mongoose;

// A single row paces the Markdown queue across every API process.
const contentMarkdownWorkerSchema = new Schema({
  _id: { type: String },
  nextRunAt: { type: Date, default: Date.now },
});

module.exports = mongoose.model('ContentMarkdownWorker', contentMarkdownWorkerSchema);
