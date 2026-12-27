"""
Retrain the crop disease detection model with the new dataset
"""

import argparse

import torch
import torch.nn as nn
import torch.optim as optim
from torch.optim.lr_scheduler import ReduceLROnPlateau
import time
import copy
from pathlib import Path
import matplotlib.pyplot as plt
import numpy as np
from datetime import datetime
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from src.dataset import PROCESSED_DATA, ROOT, create_data_loaders, get_class_weights
from src.evaluate import ModelEvaluator
from src.model import create_model, get_model_summary

class ModelTrainer:
    """Enhanced training class for crop disease detection model"""
    
    def __init__(self, model, train_loader, val_loader, class_names, device='cpu', model_save_path='models'):
        self.model = model
        self.train_loader = train_loader
        self.val_loader = val_loader
        self.class_names = class_names
        self.device = torch.device(device)
        self.model_save_path = Path(model_save_path)
        self.model_save_path.mkdir(parents=True, exist_ok=True)
        
        # Training history
        self.history = {
            'train_loss': [],
            'train_acc': [],
            'val_loss': [],
            'val_acc': [],
            'lr': []
        }
        
        # Best model tracking
        self.best_val_acc = float("-inf")
        self.best_model_weights = None
        
    def train_epoch(self, criterion, optimizer):
        """Train for one epoch"""
        self.model.train()
        running_loss = 0.0
        running_corrects = 0
        total_samples = 0
        
        for inputs, labels in self.train_loader:
            inputs = inputs.to(self.device, non_blocking=True)
            labels = labels.to(self.device, non_blocking=True)
            
            # Zero gradients
            optimizer.zero_grad()
            
            # Forward pass
            outputs = self.model(inputs)
            _, preds = torch.max(outputs, 1)
            loss = criterion(outputs, labels)
            
            # Backward pass
            loss.backward()
            optimizer.step()
            
            # Statistics
            running_loss += loss.item() * inputs.size(0)
            running_corrects += torch.sum(preds == labels.data)
            total_samples += inputs.size(0)
            
            # Clear cache periodically for GPU memory management
            if self.device.type == 'cuda' and total_samples % 500 == 0:
                torch.cuda.empty_cache()
        
        epoch_loss = running_loss / total_samples
        epoch_acc = running_corrects.double() / total_samples
        
        return epoch_loss, epoch_acc.item()
    
    def validate_epoch(self, criterion):
        """Validate for one epoch"""
        self.model.eval()
        running_loss = 0.0
        running_corrects = 0
        total_samples = 0
        
        with torch.no_grad():
            for inputs, labels in self.val_loader:
                inputs = inputs.to(self.device, non_blocking=True)
                labels = labels.to(self.device, non_blocking=True)
                
                # Forward pass
                outputs = self.model(inputs)
                _, preds = torch.max(outputs, 1)
                loss = criterion(outputs, labels)
                
                # Statistics
                running_loss += loss.item() * inputs.size(0)
                running_corrects += torch.sum(preds == labels.data)
                total_samples += inputs.size(0)
        
        epoch_loss = running_loss / total_samples
        epoch_acc = running_corrects.double() / total_samples
        
        return epoch_loss, epoch_acc.item()
    
    def train(self, num_epochs=50, learning_rate=0.001, weight_decay=1e-4, use_class_weights=True):
        """Main training loop"""
        print(f"Starting training on {self.device}")
        print(f"Training samples: {len(self.train_loader.dataset)}")
        print(f"Validation samples: {len(self.val_loader.dataset)}")
        print(f"Number of classes: {len(self.class_names)}")
        print(f"Epochs: {num_epochs}")
        print(f"Learning rate: {learning_rate}")
        print(f"Weight decay: {weight_decay}")
        print("-" * 60)
        
        # Setup criterion with class weights if specified
        if use_class_weights:
            class_weights = get_class_weights(self.train_loader.dataset).to(self.device)
            criterion = nn.CrossEntropyLoss(weight=class_weights)
            print("Using weighted CrossEntropyLoss")
        else:
            criterion = nn.CrossEntropyLoss()
        
        # Setup optimizer and scheduler
        optimizer = optim.Adam(self.model.parameters(), lr=learning_rate, weight_decay=weight_decay)
        scheduler = ReduceLROnPlateau(optimizer, mode='max', factor=0.5, patience=7)
        
        # Training loop
        start_time = time.time()
        
        for epoch in range(num_epochs):
            epoch_start_time = time.time()
            
            # Train
            train_loss, train_acc = self.train_epoch(criterion, optimizer)
            
            # Validate
            val_loss, val_acc = self.validate_epoch(criterion)
            
            # Step scheduler
            scheduler.step(val_acc)
            
            # Save history
            current_lr = optimizer.param_groups[0]['lr']
            self.history['train_loss'].append(train_loss)
            self.history['train_acc'].append(train_acc)
            self.history['val_loss'].append(val_loss)
            self.history['val_acc'].append(val_acc)
            self.history['lr'].append(current_lr)
            
            # Save best model
            if val_acc > self.best_val_acc:
                self.best_val_acc = val_acc
                self.best_model_weights = copy.deepcopy(self.model.state_dict())
            
            # Print progress
            epoch_time = time.time() - epoch_start_time
            print(f'Epoch {epoch+1:2d}/{num_epochs} | '
                  f'Train Loss: {train_loss:.4f} | Train Acc: {train_acc:.4f} | '
                  f'Val Loss: {val_loss:.4f} | Val Acc: {val_acc:.4f} | '
                  f'LR: {current_lr:.6f} | Time: {epoch_time:.1f}s')
            
            # Print GPU memory usage if available
            if self.device.type == 'cuda':
                allocated = torch.cuda.memory_allocated(0) / 1024**3
                cached = torch.cuda.memory_reserved(0) / 1024**3
                print(f'GPU Memory - Allocated: {allocated:.1f}GB | Cached: {cached:.1f}GB')
            
            # Early stopping check
            if current_lr < 1e-6:
                print("Learning rate too small, stopping training")
                break
        
        total_time = time.time() - start_time
        print(f"\nTraining completed in {total_time:.1f}s")
        print(f"Best validation accuracy: {self.best_val_acc:.4f}")
        
        # Load best model weights
        self.model.load_state_dict(self.best_model_weights)
        
        return self.history
    
    def save_model(self, filename=None):
        """Save the trained model"""
        if filename is None:
            timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
            filename = f"crop_disease_retrained_{timestamp}.pth"
        
        model_path = self.model_save_path / filename
        
        # Save model state dict along with metadata
        save_dict = {
            'model_state_dict': self.best_model_weights,
            'num_classes': len(self.class_names),
            'class_names': self.class_names,
            'best_val_acc': self.best_val_acc,
            'training_history': self.history,
            'model_architecture': 'ResNet50',
            'timestamp': datetime.now().isoformat()
        }
        
        torch.save(save_dict, model_path)
        print(f"Model saved to: {model_path}")
        
        return model_path
    
    def plot_training_curves(self, save_path='outputs'):
        """Plot and save training curves"""
        save_path = Path(save_path)
        save_path.mkdir(exist_ok=True)
        
        fig, ((ax1, ax2), (ax3, ax4)) = plt.subplots(2, 2, figsize=(15, 10))
        
        epochs = range(1, len(self.history['train_loss']) + 1)
        
        # Loss curves
        ax1.plot(epochs, self.history['train_loss'], 'b-', label='Training Loss')
        ax1.plot(epochs, self.history['val_loss'], 'r-', label='Validation Loss')
        ax1.set_title('Training and Validation Loss')
        ax1.set_xlabel('Epochs')
        ax1.set_ylabel('Loss')
        ax1.legend()
        ax1.grid(True)
        
        # Accuracy curves
        ax2.plot(epochs, self.history['train_acc'], 'b-', label='Training Accuracy')
        ax2.plot(epochs, self.history['val_acc'], 'r-', label='Validation Accuracy')
        ax2.set_title('Training and Validation Accuracy')
        ax2.set_xlabel('Epochs')
        ax2.set_ylabel('Accuracy')
        ax2.legend()
        ax2.grid(True)
        
        # Learning rate
        ax3.plot(epochs, self.history['lr'], 'g-', label='Learning Rate')
        ax3.set_title('Learning Rate Schedule')
        ax3.set_xlabel('Epochs')
        ax3.set_ylabel('Learning Rate')
        ax3.set_yscale('log')
        ax3.legend()
        ax3.grid(True)
        
        # Validation accuracy zoom
        ax4.plot(epochs, self.history['val_acc'], 'r-', label='Validation Accuracy')
        ax4.axhline(y=self.best_val_acc, color='g', linestyle='--', label=f'Best Val Acc: {self.best_val_acc:.4f}')
        ax4.set_title('Validation Accuracy (Best Model)')
        ax4.set_xlabel('Epochs')
        ax4.set_ylabel('Accuracy')
        ax4.legend()
        ax4.grid(True)
        
        plt.tight_layout()
        
        # Save plot
        plot_path = save_path / 'retrained_model_curves.png'
        plt.savefig(plot_path, dpi=300, bbox_inches='tight')
        plt.close()
        
        print(f"Training curves saved to: {plot_path}")
        
        return plot_path

def main():
    parser = argparse.ArgumentParser(description="Retrain the disease classifier and evaluate its best checkpoint")
    parser.add_argument("--data-dir", type=Path, default=PROCESSED_DATA)
    parser.add_argument("--epochs", type=int, default=50)
    parser.add_argument("--batch-size", type=int, default=None)
    parser.add_argument("--lr", type=float, default=0.001)
    parser.add_argument("--output-dir", type=Path, default=ROOT / "outputs" / "retraining")
    args = parser.parse_args()
    if args.epochs < 1:
        parser.error("--epochs must be positive")

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    batch_size = args.batch_size if args.batch_size is not None else (16 if device.type == "cuda" else 8)
    train, val, test, class_names = create_data_loaders(
        data_dir=args.data_dir, batch_size=batch_size, num_workers=4 if device.type == "cuda" else 0,
    )
    model = create_model(num_classes=len(class_names), pretrained=True, device=device)
    get_model_summary(model)
    trainer = ModelTrainer(model, train, val, class_names, device, model_save_path=args.output_dir)
    trainer.train(num_epochs=args.epochs, learning_rate=args.lr)
    trainer.save_model("crop_disease_retrained_final.pth")
    trainer.plot_training_curves(args.output_dir)

    evaluator = ModelEvaluator(model, test, class_names, device)
    y_pred, y_true, y_probs = evaluator.evaluate()
    metrics = evaluator.calculate_metrics(y_true, y_pred, y_probs)
    evaluator.print_summary(metrics)
    evaluator.plot_confusion_matrix(np.asarray(metrics["confusion_matrix"]), args.output_dir / "confusion_matrix.png")
    evaluator.save_results(metrics, args.output_dir / "results.json")


if __name__ == "__main__":
    main()
